const path = require('node:path')
const crypto = require('node:crypto')
const jsonServer = require('json-server')
const {
  prepareDatabase,
  MEALS,
  DISH_STATUS,
  ORDER_STATUS,
  SPICE_LEVELS,
  TAG_TYPES,
  isMoney,
} = require('./db.cjs')
const {
  categories: CATEGORIES,
  cuisines: CUISINES,
  defaultCuisine: DEFAULT_CUISINE,
} = require('../src/shared/dish-taxonomy.json')
const { registerAuth } = require('./auth.cjs')

const MERCHANT_NEXT = { pending: 'preparing', preparing: 'ready', ready: 'completed' }
const DEFAULT_PREP_MINUTES = 15
const DEFAULT_PAY_TIMEOUT_MINUTES = 15
const MAX_DELAY_TOTAL_MINUTES = 60
const PAYMENT_METHODS = ['campus_card', 'wechat', 'alipay']
const DISH_FIELDS = new Set([
  'id',
  'name',
  'price',
  'originalPrice',
  'image',
  'desc',
  'stall',
  'stallId',
  'category',
  'cuisine',
  'meal',
  'status',
  'listed',
  'badges',
  'spice',
  'tags',
  'rating',
  'reviewCount',
  'sales',
])
// 这些字段可以随完整对象一起提交，但服务端不会按提交值改写。
const DISH_READ_ONLY = new Set(['id', 'stall', 'stallId', 'rating', 'sales', 'reviewCount'])
const ORDER_CREATE_FIELDS = new Set([
  'items',
  'remark',
  'meal',
  'total',
  'stallId',
  'payNow',
  'paymentMethod',
])
const ORDER_UPDATE_FIELDS = new Set([
  'action',
  'status',
  'minutes',
  'reason',
  'stallId',
  'paymentMethod',
])
const ITEM_FIELDS = new Set(['dishId', 'qty'])

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100
}

function replyError(res, status, code, message, extra = {}) {
  return res.status(status).json({ message, code, ...extra })
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasControlChars(value) {
  return /[\u0000-\u001f\u007f]/.test(value)
}

function isSoldOut(dish) {
  return dish?.status === 'danger' || dish?.soldOut === true || dish?.available === false
}

/**
 * 菜品写接口的字段白名单。未知字段直接 422，服务端托管字段只校验不改写。
 * 返回值中的 data 只包含通过校验的字段，handler 再决定哪些可以落库。
 */
function parseDishInput(body, { partial = false } = {}) {
  if (!isObject(body)) return { errors: [{ field: 'body', message: '请求体必须是 JSON 对象' }] }
  const errors = []
  const add = (field, message) => errors.push({ field, message })
  const unknown = Object.keys(body).filter((key) => !DISH_FIELDS.has(key))
  for (const field of unknown) add(field, `不支持的字段 ${field}`)
  if (!partial) {
    for (const field of ['name', 'price'])
      if (body[field] === undefined) add(field, `${field} 为必填字段`)
  }

  const data = {}
  if (body.name !== undefined) {
    if (
      typeof body.name !== 'string' ||
      !body.name.trim() ||
      body.name.length > 40 ||
      hasControlChars(body.name)
    )
      add('name', '菜名需为 1–40 个字符，且不能包含控制字符')
    else data.name = body.name.trim()
  }
  if (body.price !== undefined) {
    if (!isMoney(body.price)) add('price', '价格需在 0.01–999 元之间，最多两位小数')
    else data.price = body.price
  }
  if (body.originalPrice !== undefined) {
    if (body.originalPrice === null && partial) data.originalPrice = null
    else if (!isMoney(body.originalPrice)) add('originalPrice', '原价需在 0.01–999 元之间')
    else data.originalPrice = body.originalPrice
  }
  if (body.listed !== undefined) {
    if (typeof body.listed !== 'boolean') add('listed', '上架状态必须为布尔值')
    else data.listed = body.listed
  }
  if (body.image !== undefined) {
    if (
      typeof body.image !== 'string' ||
      body.image.length > 300 ||
      !/^(\/images\/|https?:\/\/)/.test(body.image)
    )
      add('image', '图片需使用 /images/ 本地路径或 http(s) 地址')
    else data.image = body.image
  }
  if (body.desc !== undefined) {
    if (typeof body.desc !== 'string' || body.desc.length > 120 || hasControlChars(body.desc))
      add('desc', '描述最多 120 个字符，且不能包含控制字符')
    else data.desc = body.desc.trim()
  }
  if (body.category !== undefined) {
    if (!CATEGORIES.includes(body.category)) add('category', '菜品分类不在允许的枚举内')
    else data.category = body.category
  }
  if (body.cuisine !== undefined) {
    if (!CUISINES.includes(body.cuisine)) add('cuisine', '菜系不在允许的枚举内')
    else data.cuisine = body.cuisine
  }
  if (body.meal !== undefined) {
    if (!MEALS.includes(body.meal)) add('meal', '餐次不在允许的枚举内')
    else data.meal = body.meal
  }
  if (body.status !== undefined) {
    if (!DISH_STATUS.includes(body.status)) add('status', '售卖状态不在允许的枚举内')
    else data.status = body.status
  }
  if (body.badges !== undefined) {
    if (!Array.isArray(body.badges) || body.badges.length > 3)
      add('badges', 'badges 必须是最多 3 项的数组')
    else if (
      body.badges.some((badge) => typeof badge !== 'string' || !badge.trim() || badge.length > 8)
    )
      add('badges', '每个角标需为 1–8 个字符')
    else data.badges = [...new Set(body.badges.map((badge) => badge.trim()))]
  }
  if (body.spice !== undefined) {
    if (!SPICE_LEVELS.includes(body.spice)) add('spice', '辣度需为 0–3 的整数')
    else data.spice = body.spice
  }
  if (body.tags !== undefined) {
    if (!Array.isArray(body.tags) || body.tags.length > 3) add('tags', 'tags 必须是最多 3 项的数组')
    else {
      const tags = []
      for (const [index, tag] of body.tags.entries()) {
        if (!isObject(tag)) {
          add(`tags[${index}]`, '标签必须是对象')
          continue
        }
        const extra = Object.keys(tag).filter((key) => !['text', 'type'].includes(key))
        for (const field of extra) add(`tags[${index}].${field}`, '标签只支持 text/type 字段')
        if (typeof tag.text !== 'string' || !tag.text.trim() || tag.text.length > 8)
          add(`tags[${index}].text`, '标签文字需为 1–8 个字符')
        if (!TAG_TYPES.includes(tag.type)) add(`tags[${index}].type`, '标签类型不在枚举内')
        tags.push({ text: tag.text?.trim(), type: tag.type })
      }
      if (!errors.some((item) => item.field.startsWith('tags'))) data.tags = tags
    }
  }
  if (body.rating !== undefined) {
    if (
      typeof body.rating !== 'number' ||
      !Number.isFinite(body.rating) ||
      body.rating < 0 ||
      body.rating > 5
    )
      add('rating', '评分需在 0–5 之间')
    else data.rating = body.rating
  }
  if (body.sales !== undefined) {
    if (!Number.isInteger(body.sales) || body.sales < 0 || body.sales > 1_000_000)
      add('sales', '销量需为非负整数')
    else data.sales = body.sales
  }
  if (body.id !== undefined) {
    if (typeof body.id !== 'string' || !body.id) add('id', 'id 必须是非空字符串')
    else data.id = body.id
  }
  if (body.stallId !== undefined) {
    if (typeof body.stallId !== 'string' || !body.stallId)
      add('stallId', 'stallId 必须是非空字符串')
    else data.stallId = body.stallId
  }
  if (body.stall !== undefined) {
    if (typeof body.stall !== 'string' || !body.stall) add('stall', 'stall 必须是非空字符串')
    else data.stall = body.stall
  }

  return { errors, data }
}

function invalidDish(res, errors) {
  const first = errors[0]
  return replyError(
    res,
    422,
    'INVALID_FIELDS',
    first ? `菜品信息不符合要求：${first.message}` : '菜品信息不符合要求。',
    { fields: errors.map((item) => item.field) },
  )
}

function resolveMerchantStall(user, stalls) {
  if (user.role !== 'merchant' || !user.stallId) return null
  return stalls.find({ id: user.stallId }).value() || null
}

function nextDishId(dishes, orders) {
  const ids = [
    ...dishes.value().map((dish) => dish.id),
    ...orders.value().flatMap((order) => order.items.map((item) => item.dishId)),
  ]
  const highest = ids.reduce(
    (max, id) => Math.max(max, Number(/^dish-(\d+)$/.exec(id)?.[1]) || 0),
    0,
  )
  return `dish-${String(highest + 1).padStart(2, '0')}`
}

function nextOrderId(orders, at) {
  const date = new Date(at).toISOString().slice(2, 10).replace(/-/g, '')
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const id = `SG${date}${crypto.randomBytes(2).toString('hex').toUpperCase()}`
    if (!orders.find({ id }).value()) return id
  }
  throw new Error('无法生成唯一订单号')
}

function buildEtaLabel(etaMinutes, delayMinutesTotal = 0) {
  const mins = Math.max(1, Math.round(Number(etaMinutes) || DEFAULT_PREP_MINUTES))
  return delayMinutesTotal > 0
    ? `约 ${mins} 分钟（已延时 +${delayMinutesTotal} 分钟）`
    : `约 ${mins} 分钟`
}

function nextPickupCode(orders, extraActive = new Set()) {
  const active = new Set(extraActive)
  for (const order of orders.value()) {
    if (['pending', 'preparing', 'ready'].includes(order.status) && order.pickupCode) {
      active.add(String(order.pickupCode))
    }
    if (Array.isArray(order.subOrders)) {
      for (const sub of order.subOrders) {
        if (['pending', 'preparing', 'ready'].includes(sub.status) && sub.pickupCode) {
          active.add(String(sub.pickupCode))
        }
      }
    }
  }
  const start = crypto.randomInt(9000)
  for (let offset = 0; offset < 9000; offset += 1) {
    const code = String(1000 + ((start + offset) % 9000))
    if (!active.has(code)) return code
  }
  return null
}

function resolveItemStallId(item, order, dishes) {
  if (item.stallId) return item.stallId
  const found = dishes?.find({ id: item.dishId }).value()
  if (found?.stallId) return found.stallId
  return order.stallId && order.stallId !== 'multi' ? order.stallId : ''
}

function normalizeSubOrders(order, stalls, dishes) {
  const baseItems = Array.isArray(order.items) ? order.items : []
  if (Array.isArray(order.subOrders) && order.subOrders.length) {
    return order.subOrders.map((sub) => {
      const subItems = baseItems
        .filter((item) => resolveItemStallId(item, order, dishes) === sub.stallId)
        .map((item) => ({
          ...item,
          stallId: sub.stallId,
          stallName: item.stallName || sub.stallName,
        }))
      const isPending = sub.status === 'pending'
      const etaMinutes = Number(sub.etaMinutes) || DEFAULT_PREP_MINUTES
      const delayMinutesTotal = Number(sub.delayMinutesTotal) || 0
      const startedMs = Date.parse(sub.prepStartedAt || order.createdAt) || Date.now()
      const prepDeadlineAt = isPending
        ? ''
        : sub.prepDeadlineAt || new Date(startedMs + etaMinutes * 60_000).toISOString()
      const subtotal =
        typeof sub.total === 'number'
          ? round2(sub.total)
          : round2(subItems.reduce((sum, item) => sum + item.price * item.qty, 0))
      return {
        ...sub,
        items: subItems.length ? subItems : Array.isArray(sub.items) ? sub.items : [],
        total: subtotal,
        etaMinutes,
        prepStartedAt: isPending ? '' : sub.prepStartedAt || order.createdAt,
        prepDeadlineAt,
        delayCount: Number(sub.delayCount) || 0,
        delayMinutesTotal,
        delayReason: sub.delayReason || '',
        delayHistory: Array.isArray(sub.delayHistory) ? sub.delayHistory : [],
        eta: isPending ? '支付后开始备餐' : sub.eta || buildEtaLabel(etaMinutes, delayMinutesTotal),
        cancelledUnpaid: Boolean(sub.cancelledUnpaid || order.cancelledUnpaid),
        refundStatus: sub.refundStatus || (sub.status === 'refunded' ? 'approved' : ''),
        refundReason: sub.refundReason || '',
        refundRequestedAt: sub.refundRequestedAt || '',
        refundRequestedBy: sub.refundRequestedBy || '',
        refundHandledAt: sub.refundHandledAt || '',
        refundNote: sub.refundNote || '',
        refundAmount:
          sub.cancelledUnpaid || order.cancelledUnpaid
            ? 0
            : typeof sub.refundAmount === 'number'
              ? round2(sub.refundAmount)
              : sub.status === 'refunded'
                ? subtotal
                : 0,
        updatedAt: sub.updatedAt || order.updatedAt || order.createdAt,
      }
    })
  }

  // 兼容早期单档口订单（包括 db.json 种子订单）
  const fallbackStallId =
    (order.stallId && order.stallId !== 'multi' ? order.stallId : '') ||
    resolveItemStallId(baseItems[0] || {}, order, dishes) ||
    'stall-1'
  const stall = stalls?.find({ id: fallbackStallId }).value()
  const stallName = order.stallName || stall?.name || '食堂档口'
  const isPending = order.status === 'pending'
  const etaMinutes = Number(order.etaMinutes) || DEFAULT_PREP_MINUTES
  const delayMinutesTotal = Number(order.delayMinutesTotal) || 0
  const startedMs = Date.parse(order.prepStartedAt || order.createdAt) || Date.now()
  const prepDeadlineAt = isPending
    ? ''
    : order.prepDeadlineAt || new Date(startedMs + etaMinutes * 60_000).toISOString()
  return [
    {
      stallId: fallbackStallId,
      stallName,
      window: order.window || (stall?.window ? `${stallName} · ${stall.window}` : stallName),
      pickupCode: order.pickupCode || '',
      status: order.status || 'preparing',
      items: baseItems.map((item) => ({ ...item, stallId: fallbackStallId, stallName })),
      total: round2(order.total || 0),
      etaMinutes,
      prepStartedAt: isPending ? '' : order.prepStartedAt || order.createdAt,
      prepDeadlineAt,
      delayCount: Number(order.delayCount) || 0,
      delayMinutesTotal,
      delayReason: order.delayReason || '',
      delayHistory: Array.isArray(order.delayHistory) ? order.delayHistory : [],
      eta: isPending ? '支付后开始备餐' : order.eta || buildEtaLabel(etaMinutes, delayMinutesTotal),
      cancelledUnpaid: Boolean(order.cancelledUnpaid),
      refundStatus: order.refundStatus || (order.status === 'refunded' ? 'approved' : ''),
      refundReason: order.refundReason || '',
      refundRequestedAt: order.refundRequestedAt || '',
      refundRequestedBy: order.refundRequestedBy || '',
      refundHandledAt: order.refundHandledAt || '',
      refundNote: order.refundNote || '',
      refundAmount: order.cancelledUnpaid
        ? 0
        : typeof order.refundAmount === 'number'
          ? round2(order.refundAmount)
          : order.status === 'refunded'
            ? round2(order.total || 0)
            : 0,
      updatedAt: order.updatedAt || order.createdAt,
    },
  ]
}

function aggregateOrderStatus(subOrders) {
  const statuses = subOrders.map((sub) => sub.status)
  if (!statuses.length) return 'preparing'
  if (statuses.every((s) => s === 'completed')) return 'completed'
  if (statuses.every((s) => s === 'refunded')) return 'refunded'
  if (statuses.every((s) => s === 'completed' || s === 'refunded')) return 'completed'
  if (statuses.includes('ready')) return 'ready'
  if (statuses.includes('preparing')) return 'preparing'
  return 'pending'
}

function summarizeRefunds(subOrders) {
  const pendingSub = subOrders.find((sub) => sub.refundStatus === 'requested')
  const refundedSubs = subOrders.filter((sub) => sub.status === 'refunded')
  const rejectedSub = subOrders.find((sub) => sub.refundStatus === 'rejected')
  const cancelledUnpaid =
    refundedSubs.length > 0 && refundedSubs.every((sub) => Boolean(sub.cancelledUnpaid))
  const refundAmountCents = refundedSubs.reduce(
    (sum, sub) =>
      sum +
      (sub.cancelledUnpaid ? 0 : Math.round((Number(sub.refundAmount || sub.total) || 0) * 100)),
    0,
  )
  let refundStatus = ''
  if (pendingSub) refundStatus = 'requested'
  else if (refundedSubs.length && refundedSubs.length === subOrders.length)
    refundStatus = 'approved'
  else if (refundedSubs.length) refundStatus = 'partial'
  else if (rejectedSub) refundStatus = 'rejected'
  const ref = pendingSub || refundedSubs[0] || rejectedSub || null
  return {
    hasPendingRefund: Boolean(pendingSub),
    cancelledUnpaid,
    refundStatus,
    refundAmount: round2(refundAmountCents / 100),
    refundReason: ref?.refundReason || '',
    refundNote: ref?.refundNote || '',
    refundRequestedAt: ref?.refundRequestedAt || '',
    refundRequestedBy: ref?.refundRequestedBy || '',
    refundHandledAt: ref?.refundHandledAt || '',
  }
}

function syncOrderAggregate(order, subOrders, nowIso) {
  const status = aggregateOrderStatus(subOrders)
  const activeSubs = subOrders.filter((sub) => ['pending', 'preparing'].includes(sub.status))
  const refSubs = activeSubs.length ? activeSubs : subOrders
  const latestDeadlineMs = refSubs.reduce(
    (max, sub) => Math.max(max, Date.parse(sub.prepDeadlineAt) || 0),
    0,
  )
  const maxEtaMinutes = refSubs.reduce(
    (max, sub) => Math.max(max, Number(sub.etaMinutes) || DEFAULT_PREP_MINUTES),
    DEFAULT_PREP_MINUTES,
  )
  const delayCount = subOrders.reduce((sum, sub) => sum + (Number(sub.delayCount) || 0), 0)
  const delayMinutesTotal = subOrders.reduce(
    (max, sub) => Math.max(max, Number(sub.delayMinutesTotal) || 0),
    0,
  )
  const lastDelayed = subOrders.find((sub) => sub.delayReason)
  const refundSummary = summarizeRefunds(subOrders)
  const storedSubOrders = subOrders.map(({ items: _omit, ...rest }) => rest)
  return {
    ...order,
    status,
    subOrders: storedSubOrders,
    etaMinutes: maxEtaMinutes,
    prepDeadlineAt: latestDeadlineMs
      ? new Date(latestDeadlineMs).toISOString()
      : order.prepDeadlineAt,
    delayCount,
    delayMinutesTotal,
    delayReason: lastDelayed?.delayReason || '',
    delayHistory: subOrders.flatMap((sub) =>
      (sub.delayHistory || []).map((entry) => ({
        ...entry,
        stallId: sub.stallId,
        stallName: sub.stallName,
      })),
    ),
    ...refundSummary,
    eta: status === 'pending' ? '支付后开始备餐' : buildEtaLabel(maxEtaMinutes, delayMinutesTotal),
    updatedAt: nowIso,
  }
}

function merchantOwnsOrder(order, user, dishes) {
  if (!user.stallId) return false
  if (Array.isArray(order.subOrders) && order.subOrders.length) {
    return order.subOrders.some((sub) => sub.stallId === user.stallId)
  }
  if (order.stallId && order.stallId !== 'multi') return order.stallId === user.stallId
  // 兼容早期没有 stallId 的订单：按明细菜品反查档口。
  const stallIds = new Set(
    (order.items || []).map((item) => dishes.find({ id: item.dishId }).value()?.stallId),
  )
  return stallIds.has(user.stallId)
}

function presentOrderForUser(order, user, stalls, dishes) {
  const subs = normalizeSubOrders(order, stalls, dishes)
  const isMultiStall = subs.length > 1
  const refundSummary = summarizeRefunds(subs)
  const fallbackPayDeadline =
    order.status === 'pending'
      ? order.payDeadlineAt ||
        new Date(
          (Date.parse(order.createdAt) || Date.now()) + DEFAULT_PAY_TIMEOUT_MINUTES * 60_000,
        ).toISOString()
      : ''
  if (user.role !== 'merchant') {
    const primary = subs[0]
    return {
      ...order,
      isMultiStall,
      subOrders: subs,
      payDeadlineAt: fallbackPayDeadline,
      paymentMethod: order.paymentMethod || '',
      paidAt: order.paidAt || '',
      etaMinutes: order.etaMinutes || primary?.etaMinutes || DEFAULT_PREP_MINUTES,
      prepDeadlineAt:
        order.status === 'pending' ? '' : order.prepDeadlineAt || primary?.prepDeadlineAt,
      delayCount: Number(order.delayCount) || primary?.delayCount || 0,
      delayMinutesTotal: Number(order.delayMinutesTotal) || primary?.delayMinutesTotal || 0,
      delayReason: order.delayReason || primary?.delayReason || '',
      delayHistory: Array.isArray(order.delayHistory)
        ? order.delayHistory
        : primary?.delayHistory || [],
      ...refundSummary,
    }
  }

  const mySub = subs.find((sub) => sub.stallId === user.stallId)
  if (!mySub) {
    return {
      ...order,
      isMultiStall,
      subOrders: subs,
      ownStall: false,
      ...refundSummary,
    }
  }

  // 商家视角：只呈现本档口负责出货的明细、金额、取餐码、倒计时、退款与状态
  return {
    ...order,
    isMultiStall,
    ownStall: true,
    stallId: mySub.stallId,
    stallName: mySub.stallName,
    window: mySub.window,
    pickupCode: mySub.pickupCode,
    status: mySub.status,
    items: mySub.items,
    total: mySub.total,
    orderTotal: round2(order.total),
    allStallNames: subs.map((sub) => sub.stallName),
    overallStatus: order.status,
    eta: mySub.eta,
    etaMinutes: mySub.etaMinutes,
    prepStartedAt: mySub.prepStartedAt,
    prepDeadlineAt: mySub.prepDeadlineAt,
    delayCount: mySub.delayCount,
    delayMinutesTotal: mySub.delayMinutesTotal,
    delayReason: mySub.delayReason,
    delayHistory: mySub.delayHistory,
    hasPendingRefund: mySub.refundStatus === 'requested',
    refundStatus: mySub.refundStatus,
    refundReason: mySub.refundReason,
    refundRequestedAt: mySub.refundRequestedAt,
    refundRequestedBy: mySub.refundRequestedBy,
    refundHandledAt: mySub.refundHandledAt,
    refundNote: mySub.refundNote,
    refundAmount: mySub.refundAmount,
    mySubOrder: mySub,
    subOrders: [mySub],
  }
}

function createApp(options = {}) {
  const dbFile = prepareDatabase(options.dbFile)
  const server = jsonServer.create()
  const router = jsonServer.router(dbFile)
  const clock = options.clock || Date.now
  server.use(
    jsonServer.defaults({
      logger: options.logger ?? false,
      static: path.resolve(__dirname, '../public'),
    }),
  )
  server.use(jsonServer.bodyParser)
  server.get('/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.json({ status: 'ok', service: 'shiguang-campus-api' })
  })
  const { requireSession } = registerAuth(server, router.db, {
    ownsOrder: (order, user) => merchantOwnsOrder(order, user, router.db.get('dishes')),
    presentOrder: (order, user) =>
      presentOrderForUser(order, user, router.db.get('stalls'), router.db.get('dishes')),
    ...options,
    credentialFile: options.credentialFile || path.join(path.dirname(dbFile), 'auth.runtime.json'),
  })
  server.use(requireSession)

  const dishes = router.db.get('dishes')
  const stalls = router.db.get('stalls')
  const orders = router.db.get('orders')

  // 一份订单内每道菜只有一个评分，重复保存会替换旧值；跨档口合单支持对应档口取餐完成后即评价。
  server.put('/orders/:id/ratings/:dishId', (req, res) => {
    const { id, dishId } = req.params
    const order = orders.find({ id }).value()
    const user = req.auth.user
    if (!order || user.role !== 'student' || order.userId !== user.id)
      return replyError(res, 404, 'NOT_FOUND', '未找到可评价的订单。')
    const lineItem = (order.items || []).find((item) => item.dishId === dishId)
    if (!lineItem) return replyError(res, 404, 'NOT_FOUND', '订单中没有这道菜。')
    const subs = normalizeSubOrders(order, stalls, dishes)
    const dishStallId = resolveItemStallId(lineItem, order, dishes)
    const targetSub = subs.find((sub) => sub.stallId === dishStallId)
    const canRate = order.status === 'completed' || targetSub?.status === 'completed'
    if (!canRate) return replyError(res, 409, 'ORDER_INCOMPLETE', '取餐完成后即可评价。')
    const stars = req.body?.stars
    if (
      !isObject(req.body) ||
      Object.keys(req.body).length !== 1 ||
      !Number.isInteger(stars) ||
      stars < 1 ||
      stars > 5
    )
      return replyError(res, 422, 'INVALID_RATING', '请选择 1 至 5 星。')
    const ratings = { ...order.ratings, [dishId]: stars }
    orders.find({ id }).assign({ ratings }).write()
    return res.json(presentOrderForUser(orders.find({ id }).value(), user, stalls, dishes))
  })

  function withRatings(list) {
    const totals = new Map()
    for (const order of orders.value()) {
      for (const [dishId, stars] of Object.entries(order.ratings || {})) {
        const entry = totals.get(dishId) || { sum: 0, count: 0 }
        entry.sum += stars
        entry.count += 1
        totals.set(dishId, entry)
      }
    }
    return list.map((dish) => {
      const votes = totals.get(dish.id)
      return {
        ...dish,
        cuisine: dish.cuisine || DEFAULT_CUISINE,
        rating: votes ? round2(votes.sum / votes.count) : dish.rating,
        reviewCount: votes?.count || 0,
      }
    })
  }

  server.use((req, res, next) => {
    const segments = req.path.split('/').filter(Boolean)
    const resource = segments[0]
    const id = segments[1]
    const method = req.method
    const isRead = method === 'GET' || method === 'HEAD'

    if (resource === 'users' || resource === 'db')
      return replyError(res, 403, 'FORBIDDEN', '请通过本人账户接口访问个人资料。')
    if (!['dishes', 'stalls', 'orders'].includes(resource))
      return replyError(res, 404, 'NOT_FOUND', '未找到这个服务。')
    if (segments.length > 2) return replyError(res, 404, 'NOT_FOUND', '未找到这个资源。')

    // ---- 档口：只读目录，写操作统一拒绝 ----
    if (resource === 'stalls') {
      if (!isRead)
        return replyError(res, 403, 'FORBIDDEN', '档口资料由管理员维护，商家不能直接改写。')
      if (!id) return res.json(stalls.value())
      const stall = stalls.find({ id }).value()
      return stall ? res.json(stall) : replyError(res, 404, 'NOT_FOUND', '未找到这个档口。')
    }

    // ---- 菜品：登录后可读；商家只能维护本档口 ----
    if (resource === 'dishes') {
      if (isRead) {
        if (!id) {
          const ownCatalog = req.query.manage === '1' && req.auth.user.role === 'merchant'
          let list = dishes
            .value()
            .filter(
              (dish) =>
                dish.listed !== false || (ownCatalog && dish.stallId === req.auth.user.stallId),
            )
          const { stallId, stall, meal, category, cuisine, status, q } = req.query
          if (stallId !== undefined) list = list.filter((dish) => dish.stallId === stallId)
          if (stall !== undefined) list = list.filter((dish) => dish.stall === stall)
          if (meal !== undefined) {
            if (!MEALS.includes(meal))
              return replyError(res, 422, 'INVALID_QUERY', 'meal 查询参数不在枚举内。')
            list = list.filter((dish) => dish.meal === meal)
          }
          if (category !== undefined) {
            if (!CATEGORIES.includes(category))
              return replyError(res, 422, 'INVALID_QUERY', 'category 查询参数不在枚举内。')
            list = list.filter((dish) => dish.category === category)
          }
          if (cuisine !== undefined) {
            if (!CUISINES.includes(cuisine))
              return replyError(res, 422, 'INVALID_QUERY', 'cuisine 查询参数不在枚举内。')
            list = list.filter((dish) => (dish.cuisine || DEFAULT_CUISINE) === cuisine)
          }
          if (status !== undefined) {
            if (!DISH_STATUS.includes(status))
              return replyError(res, 422, 'INVALID_QUERY', 'status 查询参数不在枚举内。')
            list = list.filter((dish) => dish.status === status)
          }
          if (typeof q === 'string' && q.trim()) {
            const keyword = q.trim().toLowerCase()
            list = list.filter((dish) =>
              [
                dish.name,
                dish.desc,
                dish.stall,
                dish.category,
                dish.cuisine || DEFAULT_CUISINE,
              ].some((value) =>
                String(value || '')
                  .toLowerCase()
                  .includes(keyword),
              ),
            )
          }
          return res.json(withRatings(list))
        }
        const dish = dishes.find({ id }).value()
        return dish &&
          (dish.listed !== false ||
            (req.auth.user.role === 'merchant' && dish.stallId === req.auth.user.stallId))
          ? res.json(withRatings([dish])[0])
          : replyError(res, 404, 'NOT_FOUND', '未找到这个菜品。')
      }

      if (req.auth.user.role !== 'merchant')
        return replyError(res, 403, 'FORBIDDEN', '该操作仅限档口商家。')
      const stall = resolveMerchantStall(req.auth.user, stalls)
      if (!stall) return replyError(res, 403, 'FORBIDDEN', '商家账号未绑定有效档口，无法维护菜品。')

      if (!id) {
        if (method !== 'POST')
          return replyError(res, 405, 'METHOD_NOT_ALLOWED', '不支持的请求方式。')
        const { errors, data } = parseDishInput(req.body)
        if (errors.length) return invalidDish(res, errors)
        if (data.stallId !== undefined && data.stallId !== stall.id)
          return replyError(res, 403, 'FORBIDDEN', '只能新增本档口的菜品。')
        if (data.stall !== undefined && data.stall !== stall.name)
          return replyError(res, 403, 'FORBIDDEN', '只能新增本档口的菜品。')
        if (data.originalPrice != null && data.originalPrice < data.price)
          return invalidDish(res, [{ field: 'originalPrice', message: '原价不能低于现价' }])
        const dish = {
          id: nextDishId(dishes, orders),
          name: data.name,
          price: data.price,
          ...(data.originalPrice !== undefined ? { originalPrice: data.originalPrice } : {}),
          image: data.image || '/images/fresh-bowl.jpg',
          desc: data.desc || '',
          stall: stall.name,
          stallId: stall.id,
          category: data.category || CATEGORIES[0],
          cuisine: data.cuisine || DEFAULT_CUISINE,
          meal: data.meal || 'lunch',
          status: data.status || 'success',
          listed: data.listed ?? true,
          badges: data.badges || [],
          spice: data.spice ?? 0,
          tags: data.tags || [],
          rating: 0,
          sales: 0,
        }
        dishes.push(dish).write()
        return res.status(201).json(dish)
      }

      const current = dishes.find({ id }).value()
      if (!current) return replyError(res, 404, 'NOT_FOUND', '未找到这个菜品。')
      if (current.stallId !== stall.id)
        return replyError(res, 403, 'FORBIDDEN', '只能维护本档口的菜品。')

      if (method === 'DELETE') {
        dishes.remove({ id }).write()
        return res.status(204).end()
      }
      if (!['PUT', 'PATCH'].includes(method))
        return replyError(res, 405, 'METHOD_NOT_ALLOWED', '不支持的请求方式。')

      const { errors, data } = parseDishInput(req.body, { partial: true })
      if (errors.length) return invalidDish(res, errors)
      if (data.id !== undefined && data.id !== id)
        return invalidDish(res, [{ field: 'id', message: '不能修改菜品 id' }])
      if (data.stallId !== undefined && data.stallId !== stall.id)
        return replyError(res, 403, 'FORBIDDEN', '不能把菜品移动到其他档口。')
      if (data.stall !== undefined && data.stall !== stall.name)
        return replyError(res, 403, 'FORBIDDEN', '不能把菜品移动到其他档口。')
      const nextPrice = data.price ?? current.price
      const nextOriginal =
        data.originalPrice !== undefined ? data.originalPrice : current.originalPrice
      if (nextOriginal != null && nextOriginal < nextPrice)
        return invalidDish(res, [{ field: 'originalPrice', message: '原价不能低于现价' }])

      const patch = {}
      for (const [key, value] of Object.entries(data))
        if (!DISH_READ_ONLY.has(key)) patch[key] = value
      if (!Object.keys(patch).length) return res.json(current)
      const updated = { ...current, ...patch, stall: stall.name, stallId: stall.id }
      dishes.find({ id }).assign(updated).write()
      return res.json(updated)
    }

    // ---- 订单：学生仅本人；商家可看全部，但只能推进本档口订单 ----
    const user = req.auth.user
    const isMerchant = user.role === 'merchant'

    if (!id) {
      if (method === 'POST') {
        if (isMerchant) return replyError(res, 403, 'FORBIDDEN', '商家账户不能提交点餐订单。')
        if (!isObject(req.body))
          return replyError(res, 422, 'INVALID_ORDER', '请求体必须是 JSON 对象。')
        const unknown = Object.keys(req.body).filter((key) => !ORDER_CREATE_FIELDS.has(key))
        if (unknown.length)
          return replyError(res, 422, 'INVALID_FIELDS', `不支持的字段：${unknown.join('、')}`, {
            fields: unknown,
          })
        const { items, remark, meal, payNow, paymentMethod } = req.body
        if (!Array.isArray(items) || !items.length || items.length > 50)
          return replyError(res, 422, 'INVALID_ITEMS', '餐车为空或菜品数量异常。')
        if (meal !== undefined && !MEALS.includes(meal))
          return replyError(res, 422, 'INVALID_MEAL', '餐次不在允许的枚举内。')
        if (payNow !== undefined && typeof payNow !== 'boolean')
          return replyError(res, 422, 'INVALID_FIELDS', 'payNow 必须是布尔值。')
        if (paymentMethod !== undefined && !PAYMENT_METHODS.includes(paymentMethod))
          return replyError(res, 422, 'INVALID_FIELDS', '不支持的支付方式。')
        const shouldPayNow = payNow !== false
        const chosenMethod = shouldPayNow ? paymentMethod || 'campus_card' : ''
        if (
          remark !== undefined &&
          (typeof remark !== 'string' || remark.length > 100 || hasControlChars(remark))
        )
          return replyError(res, 422, 'INVALID_REMARK', '备注最多 100 个字符，且不能包含控制字符。')

        const requestKey = req.get('Idempotency-Key')
        if (requestKey && !/^[a-f0-9]{32}$/.test(requestKey))
          return replyError(res, 422, 'INVALID_CHECKOUT_KEY', '结算标识无效，请重新打开餐车。')
        const receipts = router.db.getState().checkoutReceipts || {}
        const receiptKey = `${user.id}:${requestKey}`
        const signature = crypto
          .createHash('sha256')
          .update(
            JSON.stringify([
              meal || 'lunch',
              remark?.trim() || '',
              items,
              shouldPayNow,
              chosenMethod,
            ]),
          )
          .digest('hex')
        const receipt = requestKey && receipts[receiptKey]
        if (receipt) {
          if (receipt.signature !== signature)
            return replyError(res, 409, 'CHECKOUT_CHANGED', '本次结算内容已改变，请重新确认。')
          const existingOrder = orders.find({ id: receipt.orderId }).value()
          return res.json(presentOrderForUser(existingOrder, user, stalls, dishes))
        }
        const normalized = []
        const seenDishes = new Set()
        const stallOrder = []
        const byStallMap = new Map()
        for (const line of items) {
          if (!isObject(line)) return replyError(res, 422, 'INVALID_ITEMS', '菜品明细必须是对象。')
          const extra = Object.keys(line).filter((key) => !ITEM_FIELDS.has(key))
          if (extra.length)
            return replyError(res, 422, 'INVALID_ITEMS', '菜品明细只支持 dishId 与 qty。', {
              fields: extra,
            })
          const dishId = line.dishId
          const qty = line.qty
          if (typeof dishId !== 'string' || !dishId)
            return replyError(res, 422, 'INVALID_ITEMS', '菜品 id 不能为空。')
          if (!Number.isInteger(qty) || qty < 1 || qty > 20)
            return replyError(res, 422, 'INVALID_ITEMS', '单个菜品数量需为 1–20 的整数。')
          if (seenDishes.has(dishId))
            return replyError(res, 422, 'INVALID_ITEMS', '同一菜品请合并为一行。')
          seenDishes.add(dishId)
          const dish = dishes.find({ id: dishId }).value()
          if (!dish) return replyError(res, 422, 'INVALID_ITEMS', '订单中包含不存在的菜品。')
          if (dish.listed === false)
            return replyError(res, 422, 'DISH_UNLISTED', `「${dish.name}」已下架，请移出餐车。`)
          if (isSoldOut(dish))
            return replyError(res, 422, 'DISH_SOLD_OUT', `「${dish.name}」今日已售罄。`)
          if (!dish.stallId)
            return replyError(res, 422, 'INVALID_ITEMS', `「${dish.name}」缺少档口信息。`)
          const stall = stalls.find({ id: dish.stallId }).value()
          if (!stall)
            return replyError(res, 422, 'INVALID_ITEMS', '订单档口不存在，请刷新菜单后重试。')
          const normalizedItem = {
            dishId: dish.id,
            name: dish.name,
            image: dish.image,
            price: round2(dish.price),
            qty,
            stallId: stall.id,
            stallName: stall.name,
          }
          normalized.push(normalizedItem)
          if (!byStallMap.has(stall.id)) {
            stallOrder.push(stall)
            byStallMap.set(stall.id, [])
          }
          byStallMap.get(stall.id).push(normalizedItem)
        }

        const nowMs = clock()
        const now = new Date(nowMs).toISOString()
        const deadline = shouldPayNow
          ? new Date(nowMs + DEFAULT_PREP_MINUTES * 60_000).toISOString()
          : ''
        const payDeadlineAt = shouldPayNow
          ? ''
          : new Date(nowMs + DEFAULT_PAY_TIMEOUT_MINUTES * 60_000).toISOString()
        const reservedCodes = new Set()
        const subOrders = []
        for (const stall of stallOrder) {
          const stallItems = byStallMap.get(stall.id)
          let pickupCode = ''
          if (shouldPayNow) {
            pickupCode = nextPickupCode(orders, reservedCodes)
            if (!pickupCode)
              return replyError(res, 503, 'PICKUP_CODES_BUSY', '当前取餐码已满，请稍后重试。')
            reservedCodes.add(pickupCode)
          }
          const subtotalCents = stallItems.reduce(
            (sum, line) => sum + Math.round(line.price * 100) * line.qty,
            0,
          )
          subOrders.push({
            stallId: stall.id,
            stallName: stall.name,
            window: stall.window ? `${stall.name} · ${stall.window}` : stall.name,
            pickupCode,
            status: shouldPayNow ? 'preparing' : 'pending',
            total: round2(subtotalCents / 100),
            etaMinutes: DEFAULT_PREP_MINUTES,
            prepStartedAt: shouldPayNow ? now : '',
            prepDeadlineAt: deadline,
            delayCount: 0,
            delayMinutesTotal: 0,
            delayReason: '',
            delayHistory: [],
            eta: shouldPayNow ? buildEtaLabel(DEFAULT_PREP_MINUTES, 0) : '支付后开始备餐',
            updatedAt: now,
          })
        }

        const isMulti = subOrders.length > 1
        const totalCents = normalized.reduce(
          (sum, line) => sum + Math.round(line.price * 100) * line.qty,
          0,
        )
        const order = {
          id: nextOrderId(orders, nowMs),
          userId: user.id,
          userName: user.displayName || user.name,
          stallId: isMulti ? 'multi' : subOrders[0].stallId,
          stallName: isMulti
            ? subOrders.map((sub) => sub.stallName).join(' + ')
            : subOrders[0].stallName,
          isMultiStall: isMulti,
          items: normalized,
          subOrders,
          total: round2(totalCents / 100),
          remark: remark ? remark.trim() : '',
          meal: meal || 'lunch',
          status: shouldPayNow ? 'preparing' : 'pending',
          paymentMethod: chosenMethod,
          paidAt: shouldPayNow ? now : '',
          payDeadlineAt,
          pickupCode: shouldPayNow
            ? isMulti
              ? subOrders.map((sub) => sub.pickupCode).join(' / ')
              : subOrders[0].pickupCode
            : '',
          window: isMulti ? subOrders.map((sub) => sub.window).join(' / ') : subOrders[0].window,
          eta: shouldPayNow ? buildEtaLabel(DEFAULT_PREP_MINUTES, 0) : '支付后开始备餐',
          etaMinutes: DEFAULT_PREP_MINUTES,
          prepStartedAt: shouldPayNow ? now : '',
          prepDeadlineAt: deadline,
          delayCount: 0,
          delayMinutesTotal: 0,
          delayReason: '',
          delayHistory: [],
          createdAt: now,
          updatedAt: now,
        }
        if (requestKey)
          router.db.getState().checkoutReceipts = {
            ...receipts,
            [receiptKey]: { orderId: order.id, signature },
          }
        orders.push(order).write()
        return res.status(201).json(presentOrderForUser(order, user, stalls, dishes))
      }

      if (method !== 'GET' && method !== 'HEAD')
        return replyError(res, 405, 'METHOD_NOT_ALLOWED', '不支持的请求方式。')

      const { status, meal } = req.query
      if (status !== undefined && !ORDER_STATUS.includes(status))
        return replyError(res, 422, 'INVALID_QUERY', 'status 查询参数不在枚举内。')
      if (meal !== undefined && !MEALS.includes(meal))
        return replyError(res, 422, 'INVALID_QUERY', 'meal 查询参数不在枚举内。')

      const base = isMerchant
        ? orders.value()
        : orders.value().filter((order) => String(order.userId) === String(user.id))
      let presented = base.map((order) => presentOrderForUser(order, user, stalls, dishes))
      if (status !== undefined) presented = presented.filter((order) => order.status === status)
      if (meal !== undefined) presented = presented.filter((order) => order.meal === meal)
      const sorted = [...presented].sort(
        (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0),
      )
      return res.json(sorted)
    }

    const order = orders.find({ id }).value()
    if (!order) return replyError(res, 404, 'NOT_FOUND', '未找到这笔订单。')

    if (method === 'GET' || method === 'HEAD') {
      if (!isMerchant && String(order.userId) !== String(user.id))
        return replyError(res, 404, 'NOT_FOUND', '未找到这笔订单。')
      return res.json(presentOrderForUser(order, user, stalls, dishes))
    }
    if (method !== 'PUT' && method !== 'PATCH')
      return replyError(res, 405, 'METHOD_NOT_ALLOWED', '不支持的请求方式。')

    if (!isObject(req.body))
      return replyError(res, 422, 'INVALID_ORDER', '请求体必须是 JSON 对象。')
    const unknown = Object.keys(req.body).filter((key) => !ORDER_UPDATE_FIELDS.has(key))
    if (unknown.length)
      return replyError(res, 422, 'INVALID_FIELDS', `不支持的字段：${unknown.join('、')}`, {
        fields: unknown,
      })
    const { action, status, minutes, reason, stallId, paymentMethod } = req.body
    const ALLOWED_ACTIONS = [
      'next',
      'confirm',
      'delay',
      'pay',
      'cancel',
      'refund_request',
      'refund_cancel',
      'refund_approve',
      'refund_reject',
      'refund',
    ]
    const REASON_ACTIONS = [
      'delay',
      'cancel',
      'refund_request',
      'refund_approve',
      'refund_reject',
      'refund',
    ]
    if (action !== undefined && !ALLOWED_ACTIONS.includes(action))
      return replyError(res, 422, 'INVALID_STATUS', '不支持的订单操作类型。')
    if (status !== undefined && !ORDER_STATUS.includes(status))
      return replyError(res, 422, 'INVALID_STATUS', '订单状态不在允许的枚举内。')
    if (action !== undefined && status !== undefined)
      return replyError(res, 422, 'INVALID_STATUS', 'action 与 status 只能提交一个。')
    if (action !== 'delay' && minutes !== undefined)
      return replyError(res, 422, 'INVALID_FIELDS', 'minutes 仅支持随延时申请提交。')
    if (action !== 'pay' && paymentMethod !== undefined)
      return replyError(res, 422, 'INVALID_FIELDS', 'paymentMethod 仅支持随支付操作提交。')
    if (paymentMethod !== undefined && !PAYMENT_METHODS.includes(paymentMethod))
      return replyError(res, 422, 'INVALID_FIELDS', '不支持的支付方式。')
    if (reason !== undefined && !REASON_ACTIONS.includes(action) && status !== 'refunded')
      return replyError(res, 422, 'INVALID_FIELDS', 'reason 仅支持随延时、取消或退款操作提交。')
    if (
      reason !== undefined &&
      (typeof reason !== 'string' || reason.length > 80 || hasControlChars(reason))
    )
      return replyError(res, 422, 'INVALID_FIELDS', '说明文字最多 80 个字符且不能包含控制字符。')
    if (stallId !== undefined && (typeof stallId !== 'string' || !stallId.trim()))
      return replyError(res, 422, 'INVALID_FIELDS', 'stallId 必须是非空字符串。')

    const subs = normalizeSubOrders(order, stalls, dishes)
    const nowMs = clock()
    const nowIso = new Date(nowMs).toISOString()

    if (isMerchant) {
      const targetSub = subs.find((sub) => sub.stallId === user.stallId)
      if (!targetSub) return replyError(res, 403, 'FORBIDDEN', '只能处理本档口负责出货的订单。')
      if (['confirm', 'pay', 'cancel', 'refund_request', 'refund_cancel'].includes(action))
        return replyError(res, 422, 'INVALID_STATUS', '该操作只能由下单学生发起。')
      if (targetSub.status === 'pending')
        return replyError(res, 422, 'ORDER_UNPAID', '订单尚未支付，请等待学生完成支付后再处理。')

      if (action === 'refund_approve') {
        if (targetSub.refundStatus !== 'requested')
          return replyError(res, 422, 'INVALID_STATUS', '当前没有待处理的退款申请。')
        if (!['pending', 'preparing', 'ready'].includes(targetSub.status))
          return replyError(res, 422, 'INVALID_STATUS', '当前订单状态不能办理退款。')
        const cleanNote = (reason || '').trim() || '商家已同意退款，款项将原路退回'
        const nextSubs = subs.map((sub) =>
          sub.stallId === targetSub.stallId
            ? {
                ...sub,
                status: 'refunded',
                refundStatus: 'approved',
                refundHandledAt: nowIso,
                refundNote: cleanNote,
                refundAmount: sub.total,
                updatedAt: nowIso,
              }
            : sub,
        )
        const updatedOrder = syncOrderAggregate(order, nextSubs, nowIso)
        orders.find({ id }).assign(updatedOrder).write()
        return res.json(presentOrderForUser(orders.find({ id }).value(), user, stalls, dishes))
      }

      if (action === 'refund_reject') {
        if (targetSub.refundStatus !== 'requested')
          return replyError(res, 422, 'INVALID_STATUS', '当前没有待处理的退款申请。')
        if (!['pending', 'preparing', 'ready'].includes(targetSub.status))
          return replyError(res, 422, 'INVALID_STATUS', '当前订单状态不能拒绝退款。')
        const cleanNote = (reason || '').trim() || '餐品已进入制作/出餐阶段，暂无法退款'
        const nextSubs = subs.map((sub) =>
          sub.stallId === targetSub.stallId
            ? {
                ...sub,
                refundStatus: 'rejected',
                refundHandledAt: nowIso,
                refundNote: cleanNote,
                updatedAt: nowIso,
              }
            : sub,
        )
        const updatedOrder = syncOrderAggregate(order, nextSubs, nowIso)
        orders.find({ id }).assign(updatedOrder).write()
        return res.json(presentOrderForUser(orders.find({ id }).value(), user, stalls, dishes))
      }

      if (action === 'refund') {
        if (!['pending', 'preparing', 'ready'].includes(targetSub.status))
          return replyError(res, 422, 'INVALID_STATUS', '仅未完成订单可由商家直接办理退款。')
        const cleanReason = (reason || '').trim() || '档口无法出餐，商家主动退款'
        const nextSubs = subs.map((sub) =>
          sub.stallId === targetSub.stallId
            ? {
                ...sub,
                status: 'refunded',
                refundStatus: 'approved',
                refundReason: sub.refundReason || cleanReason,
                refundRequestedAt: sub.refundRequestedAt || nowIso,
                refundRequestedBy: sub.refundRequestedBy || 'merchant',
                refundHandledAt: nowIso,
                refundNote: cleanReason,
                refundAmount: sub.total,
                updatedAt: nowIso,
              }
            : sub,
        )
        const updatedOrder = syncOrderAggregate(order, nextSubs, nowIso)
        orders.find({ id }).assign(updatedOrder).write()
        return res.json(presentOrderForUser(orders.find({ id }).value(), user, stalls, dishes))
      }

      if (action === 'delay') {
        if (targetSub.refundStatus === 'requested')
          return replyError(
            res,
            409,
            'REFUND_PENDING',
            '该订单有待处理的退款申请，请先同意或拒绝退款。',
          )
        if (!['pending', 'preparing'].includes(targetSub.status))
          return replyError(res, 422, 'INVALID_STATUS', '仅备餐中的订单可申请延时。')
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_DELAY_TOTAL_MINUTES)
          return replyError(res, 422, 'INVALID_DELAY', '延时时间需为 1–60 分钟的整数。')
        const nextDelayTotal = (Number(targetSub.delayMinutesTotal) || 0) + minutes
        if (nextDelayTotal > MAX_DELAY_TOTAL_MINUTES)
          return replyError(
            res,
            422,
            'DELAY_LIMIT',
            `单笔订单累计延时不能超过 ${MAX_DELAY_TOTAL_MINUTES} 分钟。`,
          )
        const cleanReason = (reason || '').trim() || '高峰期现做，稍候出餐'
        const baseDeadlineMs = Math.max(nowMs, Date.parse(targetSub.prepDeadlineAt) || nowMs)
        const nextDeadlineIso = new Date(baseDeadlineMs + minutes * 60_000).toISOString()
        const nextEtaMinutes = (Number(targetSub.etaMinutes) || DEFAULT_PREP_MINUTES) + minutes
        const nextHistory = [
          ...(Array.isArray(targetSub.delayHistory) ? targetSub.delayHistory : []),
          { minutes, reason: cleanReason, at: nowIso },
        ]
        const nextSubs = subs.map((sub) =>
          sub.stallId === targetSub.stallId
            ? {
                ...sub,
                etaMinutes: nextEtaMinutes,
                prepDeadlineAt: nextDeadlineIso,
                delayCount: (Number(sub.delayCount) || 0) + 1,
                delayMinutesTotal: nextDelayTotal,
                delayReason: cleanReason,
                delayHistory: nextHistory,
                eta: buildEtaLabel(nextEtaMinutes, nextDelayTotal),
                updatedAt: nowIso,
              }
            : sub,
        )
        const updatedOrder = syncOrderAggregate(order, nextSubs, nowIso)
        orders.find({ id }).assign(updatedOrder).write()
        return res.json(presentOrderForUser(orders.find({ id }).value(), user, stalls, dishes))
      }

      if (targetSub.refundStatus === 'requested' && status !== 'refunded')
        return replyError(
          res,
          409,
          'REFUND_PENDING',
          '该订单有待处理的退款申请，请先同意或拒绝退款。',
        )

      let next
      if (action === 'next') next = MERCHANT_NEXT[targetSub.status]
      else if (status !== undefined) {
        const forward = MERCHANT_NEXT[targetSub.status]
        if (status === forward) next = status
        else if (
          status === 'refunded' &&
          ['pending', 'preparing', 'ready'].includes(targetSub.status)
        )
          next = 'refunded'
      }
      if (!next || next === targetSub.status)
        return replyError(res, 422, 'INVALID_STATUS', '订单状态不能这样变更。')
      const nextSubs = subs.map((sub) => {
        if (sub.stallId !== targetSub.stallId) return sub
        const patch = { ...sub, status: next, updatedAt: nowIso }
        if (sub.status === 'pending' && next === 'preparing') {
          patch.prepStartedAt = nowIso
          patch.prepDeadlineAt = new Date(nowMs + DEFAULT_PREP_MINUTES * 60_000).toISOString()
        }
        if (next === 'refunded') {
          const cleanReason = (reason || '').trim() || sub.refundReason || '商家办理退款'
          patch.refundStatus = 'approved'
          patch.refundReason = cleanReason
          patch.refundRequestedAt = sub.refundRequestedAt || nowIso
          patch.refundRequestedBy = sub.refundRequestedBy || 'merchant'
          patch.refundHandledAt = nowIso
          patch.refundNote = cleanReason
          patch.refundAmount = sub.total
        }
        return patch
      })
      const updatedOrder = syncOrderAggregate(order, nextSubs, nowIso)
      orders.find({ id }).assign(updatedOrder).write()
      return res.json(presentOrderForUser(orders.find({ id }).value(), user, stalls, dishes))
    }

    if (String(order.userId) !== String(user.id))
      return replyError(res, 403, 'FORBIDDEN', '只能操作自己的订单。')

    if (action === 'pay') {
      if (!subs.some((sub) => sub.status === 'pending'))
        return replyError(res, 422, 'INVALID_STATUS', '该订单已完成支付或已关闭。')
      const chosenMethod = paymentMethod || 'campus_card'
      const prepDeadline = new Date(nowMs + DEFAULT_PREP_MINUTES * 60_000).toISOString()
      const reservedCodes = new Set()
      const nextSubs = []
      for (const sub of subs) {
        if (sub.status !== 'pending') {
          nextSubs.push(sub)
          continue
        }
        const pickupCode = nextPickupCode(orders, reservedCodes)
        if (!pickupCode)
          return replyError(res, 503, 'PICKUP_CODES_BUSY', '当前取餐码已满，请稍后重试。')
        reservedCodes.add(pickupCode)
        nextSubs.push({
          ...sub,
          status: 'preparing',
          pickupCode,
          prepStartedAt: nowIso,
          prepDeadlineAt: prepDeadline,
          etaMinutes: DEFAULT_PREP_MINUTES,
          eta: buildEtaLabel(DEFAULT_PREP_MINUTES, 0),
          updatedAt: nowIso,
        })
      }
      const isMulti = nextSubs.length > 1
      const updatedOrder = {
        ...syncOrderAggregate(order, nextSubs, nowIso),
        paymentMethod: chosenMethod,
        paidAt: nowIso,
        payDeadlineAt: '',
        prepStartedAt: nowIso,
        pickupCode: isMulti
          ? nextSubs.map((sub) => sub.pickupCode).join(' / ')
          : nextSubs[0].pickupCode,
      }
      orders.find({ id }).assign(updatedOrder).write()
      return res.json(presentOrderForUser(orders.find({ id }).value(), user, stalls, dishes))
    }

    if (action === 'cancel') {
      if (!subs.some((sub) => sub.status === 'pending'))
        return replyError(
          res,
          422,
          'INVALID_STATUS',
          '仅待支付订单可直接取消，已支付订单请申请退款。',
        )
      const cleanReason = (reason || '').trim() || '未支付取消订单'
      const nextSubs = subs.map((sub) =>
        sub.status === 'pending'
          ? {
              ...sub,
              status: 'refunded',
              cancelledUnpaid: true,
              refundStatus: 'approved',
              refundReason: cleanReason,
              refundRequestedAt: nowIso,
              refundRequestedBy: 'student',
              refundHandledAt: nowIso,
              refundNote: '订单未支付已取消，未产生扣款',
              refundAmount: 0,
              updatedAt: nowIso,
            }
          : sub,
      )
      const updatedOrder = {
        ...syncOrderAggregate(order, nextSubs, nowIso),
        payDeadlineAt: '',
      }
      orders.find({ id }).assign(updatedOrder).write()
      return res.json(presentOrderForUser(orders.find({ id }).value(), user, stalls, dishes))
    }

    if (action === 'refund_request') {
      const cleanReason = (reason || '').trim() || '临时变更计划，申请退款'
      if (subs.every((sub) => sub.status === 'pending'))
        return replyError(res, 422, 'INVALID_STATUS', '待支付订单未扣款，可直接取消订单。')
      const targets = stallId
        ? subs.filter((sub) => sub.stallId === stallId)
        : subs.filter((sub) => ['preparing', 'ready'].includes(sub.status))
      if (!targets.length) {
        return replyError(
          res,
          stallId ? 404 : 422,
          stallId ? 'NOT_FOUND' : 'INVALID_STATUS',
          stallId ? '订单中未找到该档口。' : '当前订单状态不支持申请退款。',
        )
      }
      if (targets.some((sub) => !['preparing', 'ready'].includes(sub.status)))
        return replyError(res, 422, 'INVALID_STATUS', '待支付、已完成或已退款的档口不能申请退款。')
      if (targets.every((sub) => sub.refundStatus === 'requested'))
        return replyError(res, 409, 'REFUND_ALREADY_REQUESTED', '退款申请已提交，请等待档口处理。')
      const targetIds = new Set(
        targets.filter((sub) => sub.refundStatus !== 'requested').map((sub) => sub.stallId),
      )
      const nextSubs = subs.map((sub) =>
        targetIds.has(sub.stallId)
          ? {
              ...sub,
              refundStatus: 'requested',
              refundReason: cleanReason,
              refundRequestedAt: nowIso,
              refundRequestedBy: 'student',
              refundNote: '',
              updatedAt: nowIso,
            }
          : sub,
      )
      const updatedOrder = syncOrderAggregate(order, nextSubs, nowIso)
      orders.find({ id }).assign(updatedOrder).write()
      return res.json(presentOrderForUser(orders.find({ id }).value(), user, stalls, dishes))
    }

    if (action === 'refund_cancel') {
      const targets = stallId
        ? subs.filter((sub) => sub.stallId === stallId)
        : subs.filter((sub) => sub.refundStatus === 'requested')
      if (!targets.length || !targets.some((sub) => sub.refundStatus === 'requested'))
        return replyError(res, 422, 'INVALID_STATUS', '当前没有可撤回的退款申请。')
      const targetIds = new Set(
        targets.filter((sub) => sub.refundStatus === 'requested').map((sub) => sub.stallId),
      )
      const nextSubs = subs.map((sub) =>
        targetIds.has(sub.stallId)
          ? {
              ...sub,
              refundStatus: '',
              refundReason: '',
              refundRequestedAt: '',
              refundRequestedBy: '',
              refundNote: '',
              updatedAt: nowIso,
            }
          : sub,
      )
      const updatedOrder = syncOrderAggregate(order, nextSubs, nowIso)
      orders.find({ id }).assign(updatedOrder).write()
      return res.json(presentOrderForUser(orders.find({ id }).value(), user, stalls, dishes))
    }

    if (action === 'confirm') {
      if (stallId) {
        const targetSub = subs.find((sub) => sub.stallId === stallId)
        if (!targetSub) return replyError(res, 404, 'NOT_FOUND', '订单中未找到该档口。')
        if (targetSub.status !== 'ready')
          return replyError(res, 403, 'FORBIDDEN', '该档口尚未通知取餐，暂时不能确认。')
        if (targetSub.refundStatus === 'requested')
          return replyError(res, 409, 'REFUND_PENDING', '该档口正在申请退款，请先撤回退款申请。')
        const nextSubs = subs.map((sub) =>
          sub.stallId === stallId ? { ...sub, status: 'completed', updatedAt: nowIso } : sub,
        )
        const updatedOrder = syncOrderAggregate(order, nextSubs, nowIso)
        orders.find({ id }).assign(updatedOrder).write()
        return res.json(presentOrderForUser(orders.find({ id }).value(), user, stalls, dishes))
      }
      const hasReady = subs.some(
        (sub) => sub.status === 'ready' && sub.refundStatus !== 'requested',
      )
      if (hasReady) {
        const nextSubs = subs.map((sub) =>
          sub.status === 'ready' && sub.refundStatus !== 'requested'
            ? { ...sub, status: 'completed', updatedAt: nowIso }
            : sub,
        )
        const updatedOrder = syncOrderAggregate(order, nextSubs, nowIso)
        orders.find({ id }).assign(updatedOrder).write()
        return res.json(presentOrderForUser(orders.find({ id }).value(), user, stalls, dishes))
      }
    }
    return replyError(res, 403, 'FORBIDDEN', '当前订单不能由你变更状态。')
  })

  server.use((_req, res) => replyError(res, 404, 'NOT_FOUND', '未找到这个服务。'))
  server.use((err, _req, res, _next) => {
    if (res.headersSent) return
    if (err instanceof SyntaxError || err.type === 'entity.parse.failed')
      return replyError(res, 400, 'INVALID_JSON', '请求内容格式不正确。')
    if (err.type === 'entity.too.large')
      return replyError(res, 413, 'PAYLOAD_TOO_LARGE', '提交内容过大。')
    console.error('[api]', err.message)
    return replyError(res, 500, 'INTERNAL_ERROR', '服务暂时无法完成请求，请稍后重试。')
  })
  return server
}

if (require.main === module) {
  const port = Number(process.env.API_PORT || 3001)
  const server = createApp({ dbFile: process.env.DB_FILE, logger: true })
  const listener = server.listen(port, '127.0.0.1', () =>
    console.log(`Campus API ready: http://127.0.0.1:${port}`),
  )
  listener.on('error', (error) => {
    console.error(`API cannot start: ${error.message}`)
    process.exitCode = 1
  })
}
module.exports = { createApp }
