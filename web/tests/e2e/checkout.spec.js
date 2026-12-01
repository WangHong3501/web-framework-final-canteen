import { test, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import fs from 'node:fs'
import path from 'node:path'

const shots = path.resolve(process.env.SCREENSHOT_DIR || '.local/screenshots')
fs.mkdirSync(shots, { recursive: true })
async function signIn(page, role, target, stallPattern = /青禾小厨/) {
  await page.goto(`/#/login?redirect=${encodeURIComponent(target)}`)
  await page.getByTestId(`demo-${role}`).click()
  if (role === 'merchant')
    await page
      .getByRole('dialog', { name: '选择体验档口' })
      .getByRole('button', { name: stallPattern })
      .click()
  await expect(page).toHaveURL(new RegExp(target + '$'))
}
async function scan(page) {
  await expect(page.locator('.el-message, .van-toast:visible')).toHaveCount(0)
  await page.evaluate(() => document.fonts.ready)
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(
    result.violations.map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])]),
  ).toEqual([])
}
test('两档口分别结算，商家通知取餐后学生评价，未结档口可以清空', async ({ page, browser }) => {
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await signIn(page, 'student', '/menu')
  await page.getByRole('button', { name: '将招牌红烧肉饭加入餐车' }).click()
  await page.getByRole('button', { name: '将元气藜麦轻食碗加入餐车' }).click()
  const nav = page.getByRole('navigation', { name: '主导航' })
  await nav.getByRole('link', { name: '餐车', exact: true }).click()
  await expect(page).toHaveURL(/\/cart$/)
  await page.getByRole('radio', { name: /青禾小厨/ }).check()
  await expect(page.locator('.summary-total')).toContainText('18.00')
  await scan(page)
  await page.screenshot({ path: path.join(shots, 'G5-20-按档口结算.png') })
  await page.getByRole('button', { name: /提交订单/ }).click()
  await expect(page).toHaveURL(/#\/order\/SG/)
  const id = page.url().split('/').pop()
  await expect(page.getByRole('heading', { name: '备餐中' })).toBeVisible()
  const merchantContext = await browser.newContext({ baseURL: 'http://127.0.0.1:5174' })
  const merchant = await merchantContext.newPage()
  try {
    await signIn(merchant, 'merchant', '/orders')
    const own = merchant.locator('.order-row').filter({ hasText: id })
    await own.getByRole('button', { name: '通知取餐' }).click()
    await expect(own.locator('.order-row__status')).toHaveText('待取餐')
    await merchant
      .getByRole('navigation', { name: '主导航' })
      .getByRole('link', { name: '经营概览' })
      .click()
    await expect(merchant.getByTestId('dash-metric-orders')).toBeVisible()
    await scan(merchant)
    await merchant.screenshot({ path: path.join(shots, 'G5-21-档口经营.png') })
  } finally {
    await merchantContext.close()
  }
  await nav.getByRole('link', { name: '我的', exact: true }).click()
  const ready = page
    .getByTestId('account-summary')
    .locator('small')
    .filter({ hasText: '待取餐' })
    .locator('..')
  await expect(ready).not.toContainText('0笔')
  await nav.getByRole('link', { name: '订单', exact: true }).click()
  await page
    .locator('.order-row')
    .filter({ hasText: id })
    .getByRole('button', { name: '查看详情' })
    .click()
  await page.getByRole('button', { name: '我已取餐' }).click()
  await page.getByRole('button', { name: '招牌红烧肉饭 5 星' }).click()
  await expect(page.getByText('已评 5 星')).toBeVisible()
  await page.reload()
  await expect(page.getByText('已评 5 星')).toBeVisible()
  await scan(page)
  await page.screenshot({ path: path.join(shots, 'G5-22-取餐后评价.png') })
  await nav.getByRole('link', { name: '餐车', exact: true }).click()
  await expect(page.locator('.cart-line')).toHaveCount(1)
  await expect(page.locator('.cart-line')).toContainText('元气藜麦轻食碗')
  await page.getByRole('button', { name: '清空餐车' }).click()
  await page.getByRole('button', { name: '确认清空' }).click()
  await expect(page.getByRole('heading', { name: '餐车还是空的' })).toBeVisible()
  expect(errors).toEqual([])
})

test('375px 手机使用统一入口结算、刷新读回、取消清空，其他档口操作只读', async ({
  page,
  browser,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await signIn(page, 'student', '/menu')
  const nav = page.getByRole('navigation', { name: '主导航' })
  await expect(nav).toHaveCount(1)
  await expect(nav.getByRole('link')).toHaveText(['点餐', '餐车', '订单', '我的'])
  await expect(page.getByRole('region', { name: '移动端演示' })).toHaveCount(0)
  await page.getByRole('button', { name: '增加招牌红烧肉饭', exact: true }).click()
  await page.getByRole('button', { name: '增加元气藜麦轻食碗', exact: true }).click()
  await nav.getByRole('link', { name: '餐车', exact: true }).click()
  await expect(page).toHaveURL(/\/cart$/)
  await expect(nav.getByRole('link', { name: '餐车', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await page.goBack()
  await expect(page).toHaveURL(/\/menu$/)
  await page.getByRole('button', { name: '去结算' }).click()
  await expect(page).toHaveURL(/\/cart$/)
  await expect(page.locator('.cart-line')).toHaveCount(2)
  await page.getByRole('radio', { name: /青禾小厨/ }).check()
  const remarks = page.getByLabel('本单口味备注（可选）')
  await remarks.fill('青禾这单少放辣')
  await page.getByRole('radio', { name: /轻食|绿野/ }).check()
  await expect(page.locator('.cart-summary')).toContainText('轻食小站')
  await expect(remarks).toHaveValue('')
  await page.getByRole('radio', { name: /青禾小厨/ }).check()
  await expect(remarks).toHaveValue('青禾这单少放辣')
  await page.getByRole('radio', { name: /轻食|绿野/ }).check()
  const dock = page.locator('.cart-submit-bar')
  await expect(dock).toContainText('轻食小站')
  const dockBox = await dock.boundingBox()
  const navBox = await nav.boundingBox()
  expect(dockBox.y + dockBox.height).toBeCloseTo(navBox.y, 0)
  await scan(page)
  await page.screenshot({ path: path.join(shots, 'G5-23-手机分档口结算.png') })
  await page.getByRole('button', { name: '提交订单' }).click()
  await expect(page).toHaveURL(/#\/order\/SG/)
  const id = page.url().split('/').pop()
  await expect(nav.getByRole('link', { name: '订单', exact: true })).toHaveAttribute(
    'aria-current',
    'location',
  )
  await page.reload()
  await expect(page.getByText('元气藜麦轻食碗', { exact: true })).toBeVisible()
  await nav.getByRole('link', { name: '订单', exact: true }).click()
  await expect(page.locator('.order-row').first()).toContainText(id)
  await nav.getByRole('link', { name: '点餐', exact: true }).click()
  await scan(page)
  await page.screenshot({ path: path.join(shots, 'G5-24-手机菜单.png') })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await nav.getByRole('link', { name: '餐车', exact: true }).click()
  await page.getByRole('button', { name: '清空餐车' }).click()
  await page.getByRole('button', { name: '保留菜品' }).click()
  await expect(page.locator('.cart-line')).toHaveCount(1)
  await page.getByRole('button', { name: '清空餐车' }).click()
  await page.getByRole('button', { name: '确认清空' }).click()
  await expect(page.getByRole('heading', { name: '餐车还是空的' })).toBeVisible()
  const merchantContext = await browser.newContext({ baseURL: 'http://127.0.0.1:5174' })
  const merchant = await merchantContext.newPage()
  try {
    await signIn(merchant, 'merchant', '/orders')
    const row = merchant.locator('.order-row').filter({ hasText: id })
    await expect(row).toBeVisible()
    await expect(row.getByRole('button', { name: '通知取餐' })).toHaveCount(0)
    await merchant.goto('/#/cart')
    await expect(merchant).toHaveURL(/forbidden/)
  } finally {
    await merchantContext.close()
  }
})

test('跨档口合并下单后两档口分别出货，商家端展示备餐倒计时并支持延时申请', async ({
  page,
  browser,
}) => {
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))

  await signIn(page, 'student', '/menu')
  await page.getByRole('button', { name: '将招牌红烧肉饭加入餐车' }).click()
  await page.getByRole('button', { name: '将元气藜麦轻食碗加入餐车' }).click()
  const nav = page.getByRole('navigation', { name: '主导航' })
  await nav.getByRole('link', { name: '餐车', exact: true }).click()
  await expect(page).toHaveURL(/\/cart$/)
  await expect(page.getByRole('radio', { name: /合并下单/ })).toBeChecked()
  await page.getByRole('button', { name: /提交订单/ }).click()
  await expect(page).toHaveURL(/#\/order\/SG/)
  const id = page.url().split('/').pop()

  const sub1 = page.getByTestId('suborder-stall-1')
  const sub3 = page.getByTestId('suborder-stall-3')
  await expect(sub1).toBeVisible()
  await expect(sub3).toBeVisible()
  await expect(sub1).toContainText('青禾小厨')
  await expect(sub3).toContainText('轻食小站')

  // 青禾小厨商家端：仅看到本档口菜品，倒计时可见，可申请延时并独立出餐
  const m1Context = await browser.newContext({ baseURL: 'http://127.0.0.1:5174' })
  const m1 = await m1Context.newPage()
  // 轻食小站商家端：仅看到本档口菜品，不受青禾小厨延时/出餐影响
  const m3Context = await browser.newContext({ baseURL: 'http://127.0.0.1:5174' })
  const m3 = await m3Context.newPage()
  try {
    await signIn(m1, 'merchant', '/orders', /青禾小厨/)
    const m1Row = m1.locator('.order-row').filter({ hasText: id })
    await expect(m1Row).toContainText('合单 · 仅本档口出货')
    await expect(m1Row).toContainText('招牌红烧肉饭')
    await expect(m1Row).not.toContainText('元气藜麦轻食碗')
    await expect(m1Row.getByTestId('merchant-prep-countdown')).toBeVisible()

    // 申请延时 +10 分钟
    await m1Row.getByTestId('delay-order-btn').click()
    const dialog = m1.getByRole('dialog', { name: '申请备餐延时' })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: '+10 分钟' }).click()
    await m1.screenshot({ path: path.join(shots, 'G5-25b-商家延时申请弹窗.png') })
    await dialog.getByTestId('confirm-delay-btn').click()
    await expect(dialog).toBeHidden()
    await expect(m1Row.getByTestId('merchant-prep-countdown')).toContainText('已延时 +10 分钟')
    await scan(m1)
    await m1.screenshot({ path: path.join(shots, 'G5-25-商家出餐倒计时与延时.png') })

    // 轻食小站侧验证隔离性：菜品仅限元气藜麦轻食碗，未受青禾延时影响
    await signIn(m3, 'merchant', '/orders', /轻食小站/)
    const m3Row = m3.locator('.order-row').filter({ hasText: id })
    await expect(m3Row).toContainText('合单 · 仅本档口出货')
    await expect(m3Row).toContainText('元气藜麦轻食碗')
    await expect(m3Row).not.toContainText('招牌红烧肉饭')
    await expect(m3Row.getByTestId('merchant-prep-countdown')).toBeVisible()
    await expect(m3Row.getByTestId('merchant-prep-countdown')).not.toContainText('已延时')

    // 青禾小厨先通知取餐；轻食小站仍为备餐中
    await m1Row.getByRole('button', { name: '通知取餐' }).click()
    await expect(m1Row.locator('.order-row__status')).toHaveText('待取餐')

    await m3.reload()
    await expect(
      m3.locator('.order-row').filter({ hasText: id }).locator('.order-row__status'),
    ).toHaveText('备餐中')

    // 学生端刷新：青禾小厨已可取餐，轻食小站仍在备餐
    await page.reload()
    await expect(sub1).toContainText('待取餐')
    await expect(sub3).toContainText('备餐中')
    await scan(page)
    await page.screenshot({ path: path.join(shots, 'G5-26-学生跨档口分出货详情.png') })

    // 学生先确认青禾小厨取餐并评价，轻食小站不受影响
    await sub1.getByRole('button', { name: /确认「青禾小厨」已取餐/ }).click()
    await expect(sub1).toContainText('已完成')
    await expect(sub3).toContainText('备餐中')
    await sub1.getByRole('button', { name: '招牌红烧肉饭 5 星' }).click()
    await expect(sub1.getByText('已评 5 星')).toBeVisible()

    // 轻食小站随后通知取餐，学生确认后整单完成
    await m3
      .locator('.order-row')
      .filter({ hasText: id })
      .getByRole('button', { name: '通知取餐' })
      .click()
    await page.reload()
    await sub3.getByRole('button', { name: /确认「轻食小站」已取餐/ }).click()
    await expect(page.getByRole('heading', { name: '已完成' })).toBeVisible()
  } finally {
    await m1Context.close()
    await m3Context.close()
  }
  expect(errors).toEqual([])
})

test('学生可申请并撤回退款，商家在经营概览收到提醒并同意退款后双端与统计同步', async ({
  page,
  browser,
}) => {
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))

  await signIn(page, 'student', '/menu')
  await page.getByRole('button', { name: '将招牌红烧肉饭加入餐车' }).click()
  const nav = page.getByRole('navigation', { name: '主导航' })
  await nav.getByRole('link', { name: '餐车', exact: true }).click()
  await page.getByRole('button', { name: /提交订单/ }).click()
  await expect(page).toHaveURL(/#\/order\/SG/)
  const id = page.url().split('/').pop()

  // 学生在订单列表申请退款 -> 撤回 -> 再次申请
  await nav.getByRole('link', { name: '订单', exact: true }).click()
  const row = page.locator('.order-row').filter({ hasText: id })
  await row.getByTestId('request-refund-btn').click()
  const studentDialog = page.getByRole('dialog', { name: '申请退款' })
  await expect(studentDialog).toBeVisible()
  await studentDialog.getByTestId('confirm-refund-btn').click()
  await expect(studentDialog).toBeHidden()
  await expect(row.getByTestId('refund-pending-banner')).toContainText('退款申请审核中')

  await row.getByTestId('cancel-refund-btn').click()
  await expect(row.getByTestId('refund-pending-banner')).toHaveCount(0)

  await row.getByTestId('request-refund-btn').click()
  await page.getByRole('dialog', { name: '申请退款' }).getByTestId('confirm-refund-btn').click()
  await expect(row.getByTestId('refund-pending-banner')).toBeVisible()

  // 商家端在经营概览看到待处理退款提示 -> 跳转售后筛选 -> 同意退款
  const mContext = await browser.newContext({ baseURL: 'http://127.0.0.1:5174' })
  const merchant = await mContext.newPage()
  try {
    await signIn(merchant, 'merchant', '/orders', /青禾小厨/)
    await merchant
      .getByRole('navigation', { name: '主导航' })
      .getByRole('link', { name: '经营概览' })
      .click()
    await expect(merchant.getByTestId('dash-refund-alert')).toContainText('退款申请待本档口处理')
    await merchant.getByRole('button', { name: '去处理退款' }).click()
    await expect(merchant).toHaveURL(/\/orders\?filter=refunded/)

    const mRow = merchant.locator('.order-row').filter({ hasText: id })
    await expect(mRow.getByTestId('refund-pending-banner')).toContainText('学生已申请退款')
    await mRow.getByTestId('approve-refund-btn').click()
    const mDialog = merchant.getByRole('dialog', { name: '同意退款申请' })
    await expect(mDialog).toBeVisible()
    await merchant.screenshot({ path: path.join(shots, 'G5-27-商家同意退款弹窗.png') })
    await mDialog.getByTestId('confirm-refund-btn').click()
    await expect(mDialog).toBeHidden()
    await expect(mRow.locator('.order-row__status')).toHaveText('已退款')
    await expect(mRow).toContainText('已退款 ¥18.00')
    await scan(merchant)

    // 回到经营概览核验退款统计与提示消失
    await merchant
      .getByRole('navigation', { name: '主导航' })
      .getByRole('link', { name: '经营概览' })
      .click()
    await expect(merchant.getByTestId('dash-refund-alert')).toHaveCount(0)
    await expect(merchant.locator('.dash-status')).toContainText(
      /已退款\s*[1-9]\d*\s*笔\s*·\s*¥\d+\.\d{2}/,
    )
    await scan(merchant)
    await merchant.screenshot({ path: path.join(shots, 'G5-28-经营概览已退款同步.png') })
  } finally {
    await mContext.close()
  }

  // 学生端刷新核验已退款状态与退款金额
  await page.reload()
  await expect(row.locator('.order-row__status')).toHaveText('已退款')
  await expect(row).toContainText('已退款 ¥18.00')
  await scan(page)
  expect(errors).toEqual([])
})

test('轻量化模拟支付：暂存待支付后可查看倒计时、模拟支付进入备餐，并同步经营概览', async ({
  page,
  browser,
}) => {
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))

  await signIn(page, 'student', '/menu')
  await page.getByRole('button', { name: '将招牌红烧肉饭加入餐车' }).click()
  const nav = page.getByRole('navigation', { name: '主导航' })
  await nav.getByRole('link', { name: '餐车', exact: true }).click()
  await expect(page).toHaveURL(/\/cart$/)
  await page.getByTestId('submit-unpaid-btn').click()
  await expect(page).toHaveURL(/#\/order\/SG/)
  const id = page.url().split('/').pop()

  await expect(page.getByRole('heading', { name: '待支付' })).toBeVisible()
  await expect(page.getByTestId('detail-pay-card')).toBeVisible()
  await scan(page)
  await page.screenshot({ path: path.join(shots, 'G5-29-待支付订单详情.png') })

  // 商家端查看：待支付订单显示等待支付提示且不能直接通知取餐
  const mContext = await browser.newContext({ baseURL: 'http://127.0.0.1:5174' })
  const merchant = await mContext.newPage()
  try {
    await signIn(merchant, 'merchant', '/orders', /青禾小厨/)
    const mRow = merchant.locator('.order-row').filter({ hasText: id })
    await expect(mRow.locator('.order-row__status')).toHaveText('待支付')
    await expect(mRow).toContainText('等待学生完成支付')
    await expect(mRow.getByRole('button', { name: '通知取餐' })).toHaveCount(0)

    // 经营概览「待支付」实时显示 >=1 笔
    await merchant
      .getByRole('navigation', { name: '主导航' })
      .getByRole('link', { name: '经营概览' })
      .click()
    await expect(merchant.locator('.dash-status')).toContainText(/待支付\s*[1-9]\d*\s*笔/)

    // 学生选择微信支付完成模拟支付 -> 自动进入备餐中并生成取餐码
    await page.getByRole('button', { name: /微信支付/ }).click()
    await page.getByTestId('detail-pay-now-btn').click()
    await expect(page.getByRole('heading', { name: '备餐中' })).toBeVisible()
    await expect(page.getByTestId('detail-pay-card')).toHaveCount(0)
    await expect(page.getByTestId('detail-prep-countdown')).toBeVisible()
    await expect(page.locator('.detail-head')).toContainText('微信支付')

    // 商家端刷新后自动进入备餐队列并出现备餐倒计时与通知取餐按钮
    await merchant
      .getByRole('navigation', { name: '主导航' })
      .getByRole('link', { name: '订单工作台' })
      .click()
    const mRowPaid = merchant.locator('.order-row').filter({ hasText: id })
    await expect(mRowPaid.locator('.order-row__status')).toHaveText('备餐中')
    await expect(mRowPaid.getByTestId('merchant-prep-countdown')).toBeVisible()
    await expect(mRowPaid.getByRole('button', { name: '通知取餐' })).toBeVisible()
  } finally {
    await mContext.close()
  }
  expect(errors).toEqual([])
})
