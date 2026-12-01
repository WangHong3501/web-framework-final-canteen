export const STATUS_LABEL = {
  pending: '待支付',
  preparing: '备餐中',
  ready: '待取餐',
  completed: '已完成',
  refunded: '已退款',
}
export const STATUS_TYPE = {
  pending: 'warning',
  preparing: 'info',
  ready: 'brand',
  completed: 'success',
  refunded: 'danger',
}
const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})
const clockFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})
export const DELAY_MINUTES_OPTIONS = [5, 10, 15, 20]
export const PAYMENT_METHODS = [
  { key: 'campus_card', label: '校园一卡通', note: '推荐 · 免密快付' },
  { key: 'wechat', label: '微信支付', note: '校园扫码模拟' },
  { key: 'alipay', label: '支付宝', note: '校园扫码模拟' },
]
export const PAYMENT_METHOD_LABEL = Object.fromEntries(
  PAYMENT_METHODS.map((item) => [item.key, item.label]),
)
export const DELAY_REASON_PRESETS = [
  '出餐高峰期，排队较多',
  '菜品现炒耗时，稍候出餐',
  '食材临时补货，请稍等',
  '订单份数较多，正在加紧制作',
]
export const REFUND_REASON_PRESETS_STUDENT = [
  '临时有事，无法按时取餐',
  '点错菜品或份数，需重新下单',
  '等待时间较长，暂不需要了',
  '口味备注填写有误',
]
export const REFUND_REASON_PRESETS_MERCHANT = [
  '菜品临时售罄，无法出餐',
  '食材不足，商家主动办理退款',
  '与同学协商一致取消本档口订单',
]
export const REFUND_REJECT_PRESETS = [
  '餐品已下锅制作，暂无法退款',
  '餐品已出餐装袋，请凭码及时取餐',
  '已联系同学确认继续出餐',
]
export function formatOrderTime(value) {
  const date = new Date(value)
  return value && Number.isFinite(date.getTime()) ? timeFormat.format(date) : ''
}
export function formatClockTime(value) {
  const date = new Date(value)
  return value && Number.isFinite(date.getTime()) ? clockFormat.format(date) : ''
}
export function formatDurationMs(ms) {
  const totalSec = Math.max(0, Math.floor(Math.abs(ms) / 1000))
  const hours = Math.floor(totalSec / 3600)
  const mins = Math.floor((totalSec % 3600) / 60)
  const secs = totalSec % 60
  const mm = String(mins).padStart(2, '0')
  const ss = String(secs).padStart(2, '0')
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`
}
export function prepCountdown(target, nowMs = Date.now()) {
  if (!target || target.status === 'pending') return null
  const etaMinutes = Math.max(1, Number(target.etaMinutes) || 15)
  const startedMs = Date.parse(target.prepStartedAt || target.createdAt) || nowMs
  const deadlineMs = Date.parse(target.prepDeadlineAt) || startedMs + etaMinutes * 60_000
  const remainingMs = deadlineMs - nowMs
  const totalWindowMs = Math.max(60_000, deadlineMs - startedMs)
  const overdue = remainingMs <= 0
  const urgent = !overdue && remainingMs <= 5 * 60_000
  const percent = overdue
    ? 100
    : Math.min(100, Math.max(4, Math.round((remainingMs / totalWindowMs) * 100)))
  return {
    overdue,
    urgent,
    tone: overdue ? 'danger' : urgent ? 'warning' : 'normal',
    remainingMs,
    text: formatDurationMs(remainingMs),
    deadlineText: formatClockTime(deadlineMs),
    percent,
    delayCount: Number(target.delayCount) || 0,
    delayMinutesTotal: Number(target.delayMinutesTotal) || 0,
    delayReason: target.delayReason || '',
  }
}
export function payCountdown(target, nowMs = Date.now()) {
  if (!target || target.status !== 'pending') return null
  const createdMs = Date.parse(target.createdAt) || nowMs
  const deadlineMs = Date.parse(target.payDeadlineAt) || createdMs + 15 * 60_000
  const remainingMs = deadlineMs - nowMs
  const expired = remainingMs <= 0
  return {
    expired,
    remainingMs,
    text: expired ? '00:00' : formatDurationMs(remainingMs),
    deadlineText: formatClockTime(deadlineMs),
  }
}
