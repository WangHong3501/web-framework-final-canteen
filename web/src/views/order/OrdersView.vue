<script>
import OrderShell from '@/components/order/OrderShell.vue'
import { ElMessage } from 'element-plus'
import { ordersApi } from '@/api/orders'
import { dishesApi } from '@/api/dishes'
import { requestMessage } from '@/api/http'
import { useUserStore } from '@/stores/user'
import { startLiveSync } from '@/utils/live-sync'
import {
  STATUS_LABEL,
  STATUS_TYPE,
  DELAY_MINUTES_OPTIONS,
  DELAY_REASON_PRESETS,
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABEL,
  REFUND_REASON_PRESETS_STUDENT,
  REFUND_REASON_PRESETS_MERCHANT,
  REFUND_REJECT_PRESETS,
  formatOrderTime,
  prepCountdown,
  payCountdown,
} from '@/shared/order'
import { resolveDishImage, isDishSoldOut } from '@/components/dishes/dish-meta'
import AppIcon from '@/components/ui/AppIcon.vue'
import PriceTag from '@/components/ui/PriceTag.vue'
import OrderStatusFlow from '@/components/ui/OrderStatusFlow.vue'
import EmptyState from '@/components/ui/EmptyState.vue'

const STUDENT_FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'pending', label: '待支付' },
  { key: 'active', label: '进行中' },
  { key: 'completed', label: '已完成' },
  { key: 'refunded', label: '退款/售后' },
]

const MERCHANT_FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'own-active', label: '本档口待出餐' },
  { key: 'active', label: '进行中' },
  { key: 'completed', label: '已完成' },
  { key: 'refunded', label: '退款/售后' },
]

export default {
  components: { OrderShell, AppIcon, PriceTag, OrderStatusFlow, EmptyState },
  data: () => ({
    orders: [],
    suggestions: [],
    loading: true,
    errorMsg: '',
    actingId: '',
    filter: 'all',
    now: Date.now(),
    delayDialogOpen: false,
    delayTarget: null,
    delayMinutes: 10,
    delayReason: DELAY_REASON_PRESETS[0],
    delaySubmitting: false,
    delayError: '',
    payDialogOpen: false,
    payTarget: null,
    payMethod: 'campus_card',
    paySubmitting: false,
    payError: '',
    refundDialogOpen: false,
    refundMode: 'request', // 'request' | 'direct' | 'approve' | 'reject'
    refundTarget: null,
    refundReason: '',
    refundSubmitting: false,
    refundError: '',
    PAYMENT_METHODS,
    PAYMENT_METHOD_LABEL,
    DELAY_MINUTES_OPTIONS,
    DELAY_REASON_PRESETS,
    STATUS_TYPE,
    STATUS_LABEL,
  }),
  computed: {
    user: () => useUserStore(),
    filters() {
      return this.user.isMerchant ? MERCHANT_FILTERS : STUDENT_FILTERS
    },
    activeOrders() {
      return this.orders.filter((o) => ['pending', 'preparing', 'ready'].includes(o.status))
    },
    ownActiveOrders() {
      return this.orders.filter((o) => o.ownStall && ['preparing', 'ready'].includes(o.status))
    },
    ownPendingRefundCount() {
      return this.orders.filter((o) => o.ownStall && o.refundStatus === 'requested').length
    },
    activeCount() {
      return this.activeOrders.length
    },
    ownActiveCount() {
      return this.ownActiveOrders.length
    },
    visibleOrders() {
      if (this.filter === 'pending') return this.orders.filter((o) => o.status === 'pending')
      if (this.filter === 'own-active') return this.ownActiveOrders
      if (this.filter === 'active') return this.activeOrders
      if (this.filter === 'completed') return this.orders.filter((o) => o.status === 'completed')
      if (this.filter === 'refunded')
        return this.orders.filter(
          (o) =>
            o.status === 'refunded' ||
            o.hasPendingRefund ||
            (o.refundAmount || 0) > 0 ||
            o.refundStatus === 'rejected',
        )
      return this.orders
    },
    delayRemainingCap() {
      const used = Number(this.delayTarget?.delayMinutesTotal) || 0
      return Math.max(0, 60 - used)
    },
    refundDialogTitle() {
      return (
        {
          request: '申请退款',
          direct: '商家直接退款',
          approve: '同意退款申请',
          reject: '拒绝退款申请',
        }[this.refundMode] || '退款处理'
      )
    },
    refundPresets() {
      if (this.refundMode === 'request') return REFUND_REASON_PRESETS_STUDENT
      if (this.refundMode === 'direct') return REFUND_REASON_PRESETS_MERCHANT
      if (this.refundMode === 'reject') return REFUND_REJECT_PRESETS
      return ['已确认未取餐，同意全额原路退回', '档口核实无误，同意退款']
    },
    refundConfirmLabel() {
      const amount = this.refundTarget ? `¥${Number(this.refundTarget.total).toFixed(2)}` : ''
      return (
        {
          request: `提交退款申请（${amount}）`,
          direct: `确认直接退款 ${amount}`,
          approve: `确认同意退款 ${amount}`,
          reject: '确认拒绝退款',
        }[this.refundMode] || '确认'
      )
    },
  },
  mounted() {
    const queryFilter = this.$route.query.filter
    if (typeof queryFilter === 'string' && this.filters.some((item) => item.key === queryFilter)) {
      this.filter = queryFilter
    }
    this.load()
    this.loadSuggestions()
    this._stopSync = startLiveSync(() => this.refreshSilent(), { interval: 5000 })
    this._tick = window.setInterval(() => {
      this.now = Date.now()
    }, 1000)
  },
  beforeUnmount() {
    this._stopSync?.()
    window.clearInterval(this._tick)
  },
  methods: {
    formatTime: formatOrderTime,
    countdownOf(target) {
      return prepCountdown(target, this.now)
    },
    payTimerOf(target) {
      return payCountdown(target, this.now)
    },
    image(src) {
      return resolveDishImage(src, import.meta.env.BASE_URL)
    },
    async load() {
      this.loading = true
      this.errorMsg = ''
      try {
        this.orders = await ordersApi.list()
      } catch (error) {
        this.errorMsg = requestMessage(error, '订单加载失败。')
      } finally {
        this.loading = false
      }
    },
    async refreshSilent() {
      if (
        this.loading ||
        this.actingId ||
        this.delaySubmitting ||
        this.paySubmitting ||
        this.refundSubmitting ||
        !this.user.isAuthenticated
      )
        return
      const next = await ordersApi.list()
      if (Array.isArray(next)) this.orders = next
    },
    async loadSuggestions() {
      try {
        const list = await dishesApi.list(
          this.user.isMerchant ? { stallId: this.user.user.stallId } : {},
        )
        this.suggestions = list.filter((dish) => !isDishSoldOut(dish)).slice(0, 4)
      } catch {
        this.suggestions = []
      }
    },
    async changeStatus(order, action) {
      if (this.actingId) return
      this.actingId = order.id
      try {
        await ordersApi[action](order.id)
        ElMessage.success(action === 'confirm' ? '已确认取餐' : '订单状态已更新')
        await this.load()
      } catch (error) {
        ElMessage.error(requestMessage(error))
      } finally {
        this.actingId = ''
      }
    },
    openDelayDialog(order) {
      this.delayTarget = order
      const cap = Math.max(0, 60 - (Number(order.delayMinutesTotal) || 0))
      const firstAvailable = DELAY_MINUTES_OPTIONS.find((m) => m <= cap) || Math.min(5, cap)
      this.delayMinutes = firstAvailable || 5
      this.delayReason = order.delayReason || DELAY_REASON_PRESETS[0]
      this.delayError = ''
      this.delayDialogOpen = true
    },
    async submitDelay() {
      if (!this.delayTarget || this.delaySubmitting) return
      this.delaySubmitting = true
      this.delayError = ''
      try {
        await ordersApi.delay(this.delayTarget.id, {
          minutes: Number(this.delayMinutes),
          reason: this.delayReason.trim(),
        })
        ElMessage.success(`已申请延时 +${this.delayMinutes} 分钟，学生端将同步更新`)
        this.delayDialogOpen = false
        this.delayTarget = null
        await this.load()
      } catch (error) {
        this.delayError = requestMessage(error, '延时申请失败，请稍后重试。')
      } finally {
        this.delaySubmitting = false
      }
    },
    openRefundDialog(order, mode) {
      this.refundTarget = order
      this.refundMode = mode
      this.refundError = ''
      const defaults = {
        request: REFUND_REASON_PRESETS_STUDENT[0],
        direct: REFUND_REASON_PRESETS_MERCHANT[0],
        reject: REFUND_REJECT_PRESETS[0],
        approve: '已核实，同意全额原路退回',
      }
      this.refundReason = defaults[mode] || ''
      this.refundDialogOpen = true
    },
    async submitRefundAction() {
      if (!this.refundTarget || this.refundSubmitting) return
      this.refundSubmitting = true
      this.refundError = ''
      const id = this.refundTarget.id
      const reason = this.refundReason.trim()
      try {
        if (this.refundMode === 'request') {
          await ordersApi.requestRefund(id, { reason })
          ElMessage.success('退款申请已提交，请等待档口商家处理')
        } else if (this.refundMode === 'direct') {
          await ordersApi.directRefund(id, { reason })
          ElMessage.success('已办理退款，金额将原路退回学生账户')
        } else if (this.refundMode === 'approve') {
          await ordersApi.approveRefund(id, { reason })
          ElMessage.success('已同意退款，订单状态已更新为已退款')
        } else if (this.refundMode === 'reject') {
          await ordersApi.rejectRefund(id, { reason })
          ElMessage.success('已拒绝退款申请并通知学生')
        }
        this.refundDialogOpen = false
        this.refundTarget = null
        await this.load()
      } catch (error) {
        this.refundError = requestMessage(error, '退款操作失败，请稍后重试。')
      } finally {
        this.refundSubmitting = false
      }
    },
    async cancelRefundRequest(order) {
      if (this.actingId) return
      this.actingId = order.id
      try {
        await ordersApi.cancelRefund(order.id)
        ElMessage.success('已撤回退款申请，档口将继续备餐')
        await this.load()
      } catch (error) {
        ElMessage.error(requestMessage(error))
      } finally {
        this.actingId = ''
      }
    },
    openPayDialog(order) {
      this.payTarget = order
      this.payMethod = 'campus_card'
      this.payError = ''
      this.payDialogOpen = true
    },
    async submitPay() {
      if (!this.payTarget || this.paySubmitting) return
      this.paySubmitting = true
      this.payError = ''
      try {
        await ordersApi.pay(this.payTarget.id, this.payMethod)
        ElMessage.success('支付成功，档口已开始备餐并生成取餐码')
        this.payDialogOpen = false
        this.payTarget = null
        await this.load()
      } catch (error) {
        this.payError = requestMessage(error, '支付失败，请稍后重试。')
      } finally {
        this.paySubmitting = false
      }
    },
    async cancelUnpaidOrder(order) {
      if (this.actingId) return
      this.actingId = order.id
      try {
        await ordersApi.cancel(order.id, '未支付主动取消订单')
        ElMessage.success('已取消该待支付订单')
        await this.load()
      } catch (error) {
        ElMessage.error(requestMessage(error))
      } finally {
        this.actingId = ''
      }
    },
  },
}
</script>

<template>
  <OrderShell>
    <div class="orders-page">
      <div class="order-section-head">
        <div>
          <h1>{{ user.isMerchant ? '订单工作台' : '我的订单' }}</h1>
          <p>
            {{
              user.isMerchant
                ? `本档口 ${ownActiveCount} 笔待出餐${
                    ownPendingRefundCount ? ` · ${ownPendingRefundCount} 笔退款待处理` : ''
                  } · 支持实时备餐倒计时、延时与售后退款`
                : '查看各档口备餐倒计时、取餐码、退款售后与历史订单'
            }}
          </p>
        </div>
      </div>

      <div class="filter-row">
        <button
          v-for="f in filters"
          :aria-pressed="filter === f.key"
          :key="f.key"
          type="button"
          class="category-chip"
          :class="{ 'is-active': filter === f.key }"
          @click="filter = f.key"
        >
          {{ f.label }}
        </button>
      </div>

      <div v-if="loading" class="loading-block">正在加载订单…</div>
      <div v-else-if="errorMsg" class="error-block" role="alert">
        <AppIcon name="CircleAlert" :size="22" />
        <p>{{ errorMsg }}</p>
        <el-button @click="load">重试</el-button>
      </div>
      <template v-else-if="!visibleOrders.length">
        <EmptyState
          :title="filter === 'all' ? '还没有订单记录' : '这个分类下没有订单'"
          :detail="
            filter !== 'all'
              ? ''
              : user.isMerchant
                ? '新订单会出现在这里。'
                : '下单后可在这里查看取餐进度。'
          "
          :action-label="filter !== 'all' ? '查看全部订单' : user.isMerchant ? '' : '去点餐'"
          icon="ReceiptText"
          @action="filter === 'all' ? $router.push('/menu') : (filter = 'all')"
        />

        <section v-if="suggestions.length" class="suggest-strip" aria-label="今日推荐菜品">
          <div class="suggest-strip__head">
            <div>
              <h3>{{ user.isMerchant ? '本档口今日菜品' : '今天吃点好的' }}</h3>
              <p>
                {{
                  user.isMerchant
                    ? '菜品状态一目了然，方便随时调整。'
                    : '还没想好吃什么？先看看大家常点的几道。'
                }}
              </p>
            </div>
          </div>
          <div class="suggest-strip__grid">
            <button
              v-for="dish in suggestions"
              :key="dish.id"
              type="button"
              class="suggest-card"
              @click="
                $router.push({
                  name: 'dish-detail',
                  params: { id: dish.id },
                  query: { from: 'orders' },
                })
              "
            >
              <img :src="image(dish.image)" :alt="dish.name" />
              <span class="suggest-card__body">
                <strong>{{ dish.name }}</strong>
                <PriceTag :value="dish.price" size="sm" />
              </span>
            </button>
          </div>
        </section>
      </template>

      <div v-else class="order-list">
        <article v-for="order in visibleOrders" :key="order.id" class="order-row">
          <div class="order-row__head">
            <div class="order-row__id">
              <strong>{{ order.stallName || '取餐订单' }}</strong>
              <span
                v-if="user.isMerchant && order.ownStall && order.isMultiStall"
                class="order-scope-tag order-scope-tag--multi"
              >
                合单 · 仅本档口出货
              </span>
              <span
                v-else-if="!user.isMerchant && order.isMultiStall"
                class="order-scope-tag order-scope-tag--multi"
              >
                跨档口合单（{{ order.subOrders?.length || 2 }} 档口）
              </span>
              <span
                v-else-if="user.isMerchant && !order.ownStall"
                class="order-scope-tag order-scope-tag--readonly"
              >
                其他档口 · 仅查看
              </span>
              <span>{{ order.id }}</span>
              <span>{{ formatTime(order.createdAt) }}</span>
            </div>
            <span class="order-row__status" :class="`st-${STATUS_TYPE[order.status]}`">
              {{ STATUS_LABEL[order.status] }}
            </span>
          </div>

          <div class="order-row__body">
            <div class="order-row__thumbs">
              <img
                v-for="item in order.items.slice(0, 4)"
                :key="item.dishId"
                :src="image(item.image)"
                :alt="item.name"
              />
              <span v-if="order.items.length > 4" class="more">+{{ order.items.length - 4 }}</span>
            </div>
            <div class="order-row__desc">
              {{ order.items.map((i) => `${i.name}×${i.qty}`).join('、') }}
              <small
                v-if="user.isMerchant && order.ownStall && order.isMultiStall"
                class="multi-sub-note"
              >
                仅显示本档口菜品与小计（全单含 {{ order.allStallNames?.join('、') }}）
              </small>
            </div>
            <PriceTag :value="order.total" size="md" />
          </div>

          <!-- 待支付提示条（学生支付倒计时 / 商家等待提示） -->
          <div
            v-if="order.status === 'pending' && payTimerOf(order)"
            class="pay-pending-bar"
            data-testid="student-pay-countdown"
          >
            <AppIcon name="Wallet" :size="15" />
            <span v-if="!user.isMerchant">
              待支付 · 剩余 <strong>{{ payTimerOf(order).text }}</strong>（{{
                payTimerOf(order).deadlineText
              }}
              前），支付后档口立即开始备餐
            </span>
            <span v-else> 等待学生完成支付，支付后将自动生成取餐码并进入备餐倒计时 </span>
          </div>

          <!-- 商家出餐备餐倒计时与延时状态条 -->
          <div
            v-if="
              user.isMerchant &&
              order.ownStall &&
              order.status === 'preparing' &&
              countdownOf(order)
            "
            class="prep-timer"
            :class="`prep-timer--${countdownOf(order).tone}`"
            data-testid="merchant-prep-countdown"
          >
            <div class="prep-timer__top">
              <span class="prep-timer__label">
                <AppIcon name="Timer" :size="15" />
                {{
                  countdownOf(order).overdue
                    ? '已超时'
                    : countdownOf(order).urgent
                      ? '即将超时'
                      : '备餐倒计时'
                }}
              </span>
              <strong class="prep-timer__clock">
                {{ countdownOf(order).overdue ? '+' : '' }}{{ countdownOf(order).text }}
              </strong>
              <span class="prep-timer__meta">
                预计 {{ countdownOf(order).deadlineText }} 前出餐
              </span>
              <span v-if="countdownOf(order).delayMinutesTotal > 0" class="prep-timer__delay">
                已延时 +{{ countdownOf(order).delayMinutesTotal }} 分钟
                <template v-if="countdownOf(order).delayReason">
                  · {{ countdownOf(order).delayReason }}
                </template>
              </span>
            </div>
            <div class="prep-timer__track" aria-hidden="true">
              <span
                class="prep-timer__fill"
                :style="{ width: `${countdownOf(order).percent}%` }"
              ></span>
            </div>
          </div>

          <!-- 学生端多档口合单分档口状态与倒计时概览 -->
          <div
            v-if="!user.isMerchant && order.isMultiStall && order.subOrders?.length > 1"
            class="suborder-strip"
          >
            <div v-for="sub in order.subOrders" :key="sub.stallId" class="suborder-chip">
              <span class="suborder-chip__stall">
                <AppIcon name="Store" :size="13" />{{ sub.stallName }}
              </span>
              <span class="suborder-chip__status" :class="`st-${STATUS_TYPE[sub.status]}`">
                {{ STATUS_LABEL[sub.status] }}
              </span>
              <span v-if="sub.status === 'preparing'" class="suborder-chip__timer">
                <AppIcon name="Timer" :size="12" />
                {{ countdownOf(sub).overdue ? '已超时 ' : '剩余 ' }}{{ countdownOf(sub).text }}
              </span>
              <span
                v-if="sub.delayMinutesTotal > 0 && sub.status === 'preparing'"
                class="suborder-chip__delay"
              >
                已延时 +{{ sub.delayMinutesTotal }}m
              </span>
              <span
                v-if="sub.pickupCode && ['preparing', 'ready'].includes(sub.status)"
                class="suborder-chip__code"
              >
                取餐码 {{ sub.pickupCode }}
              </span>
            </div>
          </div>

          <!-- 学生端单档口备餐倒计时提示 -->
          <div
            v-else-if="!user.isMerchant && order.status === 'preparing' && countdownOf(order)"
            class="student-prep-hint"
            :class="{ 'is-delayed': countdownOf(order).delayMinutesTotal > 0 }"
          >
            <AppIcon name="Timer" :size="14" />
            <span>
              {{
                countdownOf(order).overdue
                  ? `已超出预计时间 ${countdownOf(order).text}`
                  : `预计出餐倒计时 ${countdownOf(order).text}（${countdownOf(order).deadlineText} 前）`
              }}
            </span>
            <span v-if="countdownOf(order).delayMinutesTotal > 0" class="student-prep-hint__delay">
              商家已申请延时 +{{ countdownOf(order).delayMinutesTotal }} 分钟：{{
                countdownOf(order).delayReason
              }}
            </span>
          </div>

          <!-- 退款申请/审核状态横幅 -->
          <div
            v-if="order.refundStatus === 'requested' && (!user.isMerchant || order.ownStall)"
            class="refund-banner refund-banner--pending"
            data-testid="refund-pending-banner"
          >
            <div class="refund-banner__copy">
              <AppIcon name="Undo2" :size="15" />
              <div>
                <strong>{{
                  user.isMerchant ? '学生已申请退款（待本档口处理）' : '退款申请审核中'
                }}</strong>
                <span>
                  原因：{{ order.refundReason || '临时变更计划' }}
                  <template v-if="!user.isMerchant && order.isMultiStall">
                    · 请进入详情查看各档口售后进度
                  </template>
                </span>
              </div>
            </div>
            <div v-if="user.isMerchant && order.ownStall" class="refund-banner__actions">
              <el-button
                size="small"
                plain
                data-testid="reject-refund-btn"
                @click="openRefundDialog(order, 'reject')"
              >
                拒绝退款
              </el-button>
              <el-button
                size="small"
                type="danger"
                data-testid="approve-refund-btn"
                @click="openRefundDialog(order, 'approve')"
              >
                同意退款
              </el-button>
            </div>
          </div>
          <div
            v-else-if="
              order.refundStatus === 'rejected' &&
              !['completed', 'refunded'].includes(order.status) &&
              (!user.isMerchant || order.ownStall)
            "
            class="refund-banner refund-banner--rejected"
          >
            <div class="refund-banner__copy">
              <AppIcon name="CircleAlert" :size="15" />
              <div>
                <strong>退款申请未通过</strong>
                <span>商家说明：{{ order.refundNote || '餐品已进入出餐流程，暂无法退款' }}</span>
              </div>
            </div>
          </div>

          <OrderStatusFlow
            v-if="!order.isMultiStall || user.isMerchant"
            :status="order.status"
            :refund-amount="order.refundAmount || order.total"
            :refund-reason="order.refundReason"
            :refund-note="order.refundNote"
            :cancelled-unpaid="Boolean(order.cancelledUnpaid)"
            compact
          />

          <div class="order-row__foot">
            <span
              v-if="
                order.pickupCode &&
                ['preparing', 'ready'].includes(order.status) &&
                (!order.isMultiStall || user.isMerchant)
              "
              class="pickup-inline"
            >
              <AppIcon name="Ticket" :size="15" /> 取餐码 <strong>{{ order.pickupCode }}</strong>
            </span>
            <span v-else-if="order.status === 'pending'" class="pickup-inline">
              <AppIcon name="Wallet" :size="15" /> 支付后自动生成取餐码
            </span>
            <span v-else-if="!user.isMerchant && order.isMultiStall" class="pickup-inline">
              <AppIcon name="Store" :size="15" /> 请进入详情按档口分别凭码取餐或申请退款
            </span>
            <span v-else></span>
            <div class="order-row__actions">
              <el-button
                size="small"
                text
                @click="$router.push({ name: 'order-detail', params: { id: order.id } })"
              >
                查看详情
              </el-button>
              <el-button
                v-if="!user.isMerchant && order.status === 'pending'"
                size="small"
                plain
                data-testid="cancel-unpaid-btn"
                :loading="actingId === order.id"
                @click="cancelUnpaidOrder(order)"
              >
                取消订单
              </el-button>
              <el-button
                v-if="!user.isMerchant && order.status === 'pending'"
                size="small"
                type="primary"
                data-testid="pay-order-btn"
                :disabled="actingId === order.id"
                @click="openPayDialog(order)"
              >
                去支付
              </el-button>
              <el-button
                v-if="
                  user.isMerchant &&
                  order.ownStall &&
                  order.status === 'preparing' &&
                  order.refundStatus !== 'requested'
                "
                size="small"
                plain
                data-testid="delay-order-btn"
                :disabled="actingId === order.id || (order.delayMinutesTotal || 0) >= 60"
                @click="openDelayDialog(order)"
              >
                <AppIcon name="Clock3" :size="14" />申请延时
              </el-button>
              <el-button
                v-if="
                  user.isMerchant &&
                  order.ownStall &&
                  ['preparing', 'ready'].includes(order.status) &&
                  order.refundStatus !== 'requested'
                "
                size="small"
                plain
                class="refund-outline-btn"
                data-testid="merchant-refund-btn"
                :disabled="actingId === order.id"
                @click="openRefundDialog(order, 'direct')"
              >
                <AppIcon name="Undo2" :size="14" />退款
              </el-button>
              <el-button
                v-if="
                  user.isMerchant &&
                  order.ownStall &&
                  ['preparing', 'ready'].includes(order.status) &&
                  order.refundStatus !== 'requested'
                "
                size="small"
                type="primary"
                :loading="actingId === order.id"
                @click="changeStatus(order, 'advance')"
              >
                {{ { preparing: '通知取餐', ready: '完成交付' }[order.status] }}
              </el-button>
              <el-button
                v-if="
                  !user.isMerchant &&
                  !order.isMultiStall &&
                  ['preparing', 'ready'].includes(order.status) &&
                  order.refundStatus !== 'requested'
                "
                size="small"
                plain
                class="refund-outline-btn"
                data-testid="request-refund-btn"
                :disabled="actingId === order.id"
                @click="openRefundDialog(order, 'request')"
              >
                申请退款
              </el-button>
              <el-button
                v-if="!user.isMerchant && !order.isMultiStall && order.refundStatus === 'requested'"
                size="small"
                plain
                data-testid="cancel-refund-btn"
                :loading="actingId === order.id"
                @click="cancelRefundRequest(order)"
              >
                撤回退款
              </el-button>
              <el-button
                v-if="
                  !user.isMerchant &&
                  !order.isMultiStall &&
                  order.status === 'ready' &&
                  order.refundStatus !== 'requested'
                "
                size="small"
                type="primary"
                :loading="actingId === order.id"
                @click="changeStatus(order, 'confirm')"
              >
                我已取餐
              </el-button>
              <el-button
                v-if="!user.isMerchant && order.isMultiStall && order.status === 'ready'"
                size="small"
                type="primary"
                @click="$router.push({ name: 'order-detail', params: { id: order.id } })"
              >
                去分档口取餐
              </el-button>
            </div>
          </div>
        </article>
      </div>
    </div>

    <el-dialog
      v-model="delayDialogOpen"
      title="申请备餐延时"
      width="min(460px, calc(100% - 32px))"
      destroy-on-close
      :close-on-click-modal="!delaySubmitting"
    >
      <div v-if="delayTarget" class="delay-dialog">
        <p class="delay-dialog__summary">
          <strong>{{ delayTarget.stallName }}</strong> · 订单 {{ delayTarget.id }}
          <span>（本单还可延时最多 {{ delayRemainingCap }} 分钟）</span>
        </p>

        <div class="delay-dialog__field">
          <span class="delay-dialog__label">选择延长时间</span>
          <div class="delay-presets" role="group" aria-label="选择延长时间">
            <button
              v-for="mins in DELAY_MINUTES_OPTIONS"
              :key="mins"
              type="button"
              :disabled="mins > delayRemainingCap || delaySubmitting"
              :aria-pressed="delayMinutes === mins"
              :class="{ 'is-active': delayMinutes === mins }"
              @click="delayMinutes = mins"
            >
              +{{ mins }} 分钟
            </button>
          </div>
        </div>

        <div class="delay-dialog__field">
          <span class="delay-dialog__label">延时原因（学生端可见）</span>
          <div class="delay-reasons">
            <button
              v-for="preset in DELAY_REASON_PRESETS"
              :key="preset"
              type="button"
              :disabled="delaySubmitting"
              :class="{ 'is-active': delayReason === preset }"
              @click="delayReason = preset"
            >
              {{ preset }}
            </button>
          </div>
          <el-input
            v-model="delayReason"
            maxlength="80"
            show-word-limit
            :disabled="delaySubmitting"
            placeholder="请输入延时说明…"
            aria-label="延时原因说明"
          />
        </div>

        <p v-if="delayError" class="form-error" role="alert">
          <AppIcon name="CircleAlert" :size="16" />{{ delayError }}
        </p>
      </div>
      <template #footer>
        <el-button :disabled="delaySubmitting" @click="delayDialogOpen = false">取消</el-button>
        <el-button
          type="primary"
          :loading="delaySubmitting"
          :disabled="delayRemainingCap <= 0"
          data-testid="confirm-delay-btn"
          @click="submitDelay"
        >
          确认延时 +{{ delayMinutes }} 分钟
        </el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="refundDialogOpen"
      :title="refundDialogTitle"
      width="min(460px, calc(100% - 32px))"
      destroy-on-close
      :close-on-click-modal="!refundSubmitting"
    >
      <div v-if="refundTarget" class="delay-dialog">
        <p class="delay-dialog__summary">
          <strong>{{ refundTarget.stallName }}</strong> · 订单 {{ refundTarget.id }}
          <span>（涉及金额 ¥{{ Number(refundTarget.total).toFixed(2) }}）</span>
        </p>

        <p
          v-if="['approve', 'reject'].includes(refundMode) && refundTarget.refundReason"
          class="refund-dialog__origin"
        >
          学生退款原因：<strong>{{ refundTarget.refundReason }}</strong>
        </p>

        <div class="delay-dialog__field">
          <span class="delay-dialog__label">
            {{
              refundMode === 'reject'
                ? '拒绝说明（学生端可见）'
                : refundMode === 'approve'
                  ? '处理备注（可选）'
                  : '退款原因'
            }}
          </span>
          <div class="delay-reasons">
            <button
              v-for="preset in refundPresets"
              :key="preset"
              type="button"
              :disabled="refundSubmitting"
              :class="{ 'is-active': refundReason === preset }"
              @click="refundReason = preset"
            >
              {{ preset }}
            </button>
          </div>
          <el-input
            v-model="refundReason"
            maxlength="80"
            show-word-limit
            :disabled="refundSubmitting"
            placeholder="请输入说明…"
            aria-label="退款说明"
          />
        </div>

        <p v-if="refundError" class="form-error" role="alert">
          <AppIcon name="CircleAlert" :size="16" />{{ refundError }}
        </p>
      </div>
      <template #footer>
        <el-button :disabled="refundSubmitting" @click="refundDialogOpen = false">取消</el-button>
        <el-button
          :type="refundMode === 'reject' ? 'primary' : 'danger'"
          :loading="refundSubmitting"
          data-testid="confirm-refund-btn"
          @click="submitRefundAction"
        >
          {{ refundConfirmLabel }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="payDialogOpen"
      title="模拟支付订单"
      width="min(440px, calc(100% - 32px))"
      destroy-on-close
      :close-on-click-modal="!paySubmitting"
    >
      <div v-if="payTarget" class="delay-dialog">
        <p class="delay-dialog__summary">
          <strong>{{ payTarget.stallName }}</strong> · 订单 {{ payTarget.id }}
          <span>（应付 ¥{{ Number(payTarget.total).toFixed(2) }}）</span>
        </p>

        <div class="delay-dialog__field">
          <span class="delay-dialog__label">选择支付方式（演示模拟扣款）</span>
          <div class="pay-dialog-methods" role="group" aria-label="选择模拟支付方式">
            <button
              v-for="method in PAYMENT_METHODS"
              :key="method.key"
              type="button"
              :disabled="paySubmitting"
              :aria-pressed="payMethod === method.key"
              :class="{ 'is-active': payMethod === method.key }"
              @click="payMethod = method.key"
            >
              <strong>{{ method.label }}</strong>
              <small>{{ method.note }}</small>
            </button>
          </div>
        </div>

        <p v-if="payError" class="form-error" role="alert">
          <AppIcon name="CircleAlert" :size="16" />{{ payError }}
        </p>
      </div>
      <template #footer>
        <el-button :disabled="paySubmitting" @click="payDialogOpen = false">暂不支付</el-button>
        <el-button
          type="primary"
          :loading="paySubmitting"
          data-testid="confirm-pay-btn"
          @click="submitPay"
        >
          确认支付 ¥{{ payTarget ? Number(payTarget.total).toFixed(2) : '0.00' }}
        </el-button>
      </template>
    </el-dialog>
  </OrderShell>
</template>

<style scoped>
.orders-page {
  max-width: 940px;
  margin: 0 auto;
  padding-bottom: var(--space-8);
}
.filter-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-bottom: var(--space-5);
}
.category-chip {
  padding: 7px 18px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--muted);
  font-size: var(--fs-13);
  font-weight: var(--fw-medium);
  transition: all var(--dur-fast) var(--ease-out);
}
.category-chip.is-active {
  background: var(--forest);
  border-color: var(--forest);
  color: var(--white);
}
.loading-block,
.error-block {
  display: grid;
  place-items: center;
  gap: var(--space-3);
  padding: var(--space-9);
  color: var(--muted);
}
.error-block {
  color: var(--danger-600);
}
.order-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.order-row {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  padding: var(--space-5);
  box-shadow: var(--shadow-2);
  transition: box-shadow var(--dur-base) var(--ease-out);
}
.order-row:hover {
  box-shadow: var(--shadow-3);
}
.order-row__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding-bottom: var(--space-3);
  border-bottom: 1px solid var(--line);
}
.order-row__id {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.order-row__id strong {
  font-size: var(--fs-14);
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}
.order-row__id > span {
  font-size: var(--fs-12);
  color: var(--muted);
}
.order-scope-tag {
  padding: 2px 9px;
  border-radius: var(--radius-pill);
  font-size: var(--fs-11);
  font-weight: var(--fw-semibold);
}
.order-scope-tag--multi {
  background: var(--brand-50);
  color: var(--forest) !important;
}
.order-scope-tag--readonly {
  background: var(--gray-100);
  color: var(--muted) !important;
}
.order-row__status {
  padding: 3px 12px;
  border-radius: var(--radius-xs);
  font-size: var(--fs-12);
  font-weight: var(--fw-medium);
  flex-shrink: 0;
}
.st-warning {
  color: var(--warning-600);
  background: var(--warning-100);
}
.st-info {
  color: var(--info-600);
  background: var(--info-100);
}
.st-brand {
  color: var(--sem-brand);
  background: var(--sem-brand-bg);
}
.st-success {
  color: var(--success-600);
  background: var(--success-100);
}
.st-danger {
  color: var(--danger-600);
  background: var(--danger-100);
}
.st-sold {
  color: var(--white);
  background: var(--sem-sold);
}
.order-row__body {
  display: flex;
  align-items: center;
  gap: var(--space-4);
  padding: var(--space-4) 0;
}
.order-row__thumbs {
  display: flex;
  gap: 6px;
  flex-shrink: 0;
}
.order-row__thumbs img {
  width: 46px;
  height: 46px;
  object-fit: cover;
  border-radius: var(--radius-sm);
  background: var(--gray-100);
}
.order-row__thumbs .more {
  width: 46px;
  height: 46px;
  display: grid;
  place-items: center;
  border-radius: var(--radius-sm);
  background: var(--gray-100);
  color: var(--muted);
  font-size: var(--fs-12);
}
.order-row__desc {
  flex: 1;
  min-width: 0;
  font-size: var(--fs-13);
  color: var(--muted);
}
.multi-sub-note {
  display: block;
  margin-top: 4px;
  font-size: var(--fs-11);
  color: var(--forest);
}
.prep-timer {
  margin-bottom: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-lg);
  border: 1px solid var(--brand-200);
  background: var(--brand-50);
}
.prep-timer--warning {
  border-color: var(--warning-line);
  background: var(--warning-100);
}
.prep-timer--danger {
  border-color: var(--danger-line);
  background: var(--danger-100);
}
.prep-timer__top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-3);
  margin-bottom: var(--space-2);
}
.prep-timer__label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--fs-12);
  font-weight: var(--fw-semibold);
  color: var(--forest);
}
.prep-timer--warning .prep-timer__label,
.prep-timer--warning .prep-timer__clock {
  color: var(--warning-600);
}
.prep-timer--danger .prep-timer__label,
.prep-timer--danger .prep-timer__clock {
  color: var(--danger-600);
}
.prep-timer__clock {
  font-family: var(--font-mono);
  font-size: var(--fs-18);
  font-weight: 700;
  color: var(--forest);
  font-variant-numeric: tabular-nums;
}
.prep-timer__meta {
  font-size: var(--fs-12);
  color: var(--muted);
}
.prep-timer__delay {
  margin-left: auto;
  padding: 2px 10px;
  border-radius: var(--radius-pill);
  background: var(--surface);
  border: 1px solid var(--warning-line);
  color: var(--warning-600);
  font-size: var(--fs-11);
  font-weight: var(--fw-medium);
}
.prep-timer__track {
  height: 5px;
  border-radius: var(--radius-pill);
  background: rgba(35, 75, 54, 0.12);
  overflow: hidden;
}
.prep-timer__fill {
  display: block;
  height: 100%;
  border-radius: var(--radius-pill);
  background: var(--forest);
  transition: width 0.4s ease;
}
.prep-timer--warning .prep-timer__fill {
  background: var(--warning-600);
}
.prep-timer--danger .prep-timer__fill {
  background: var(--danger-600);
}
.suborder-strip {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: var(--space-3);
  padding: var(--space-3);
  border-radius: var(--radius-lg);
  background: var(--canvas);
  border: 1px solid var(--line);
}
.suborder-chip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  font-size: var(--fs-12);
}
.suborder-chip__stall {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-weight: var(--fw-semibold);
  color: var(--ink);
}
.suborder-chip__status {
  padding: 1px 8px;
  border-radius: var(--radius-xs);
  font-size: var(--fs-11);
  font-weight: var(--fw-medium);
}
.suborder-chip__timer {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--forest);
  font-variant-numeric: tabular-nums;
}
.suborder-chip__delay {
  padding: 1px 7px;
  border-radius: var(--radius-pill);
  background: var(--warning-100);
  color: var(--warning-600);
  font-size: var(--fs-11);
}
.suborder-chip__code {
  margin-left: auto;
  font-family: var(--font-mono);
  color: var(--forest);
  font-weight: var(--fw-semibold);
}
.student-prep-hint {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
  margin-bottom: var(--space-3);
  padding: 8px 12px;
  border-radius: var(--radius-md);
  background: var(--brand-50);
  color: var(--forest);
  font-size: var(--fs-12);
  font-variant-numeric: tabular-nums;
}
.student-prep-hint.is-delayed {
  background: var(--warning-100);
  color: var(--warning-600);
}
.student-prep-hint__delay {
  font-weight: var(--fw-semibold);
}
.order-row__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-3);
  padding-top: var(--space-3);
  border-top: 1px solid var(--line);
}
.pickup-inline {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-12);
  color: var(--muted);
}
.pickup-inline strong {
  font-family: var(--font-mono);
  font-size: var(--fs-16);
  color: var(--forest);
  letter-spacing: 0.1em;
}
.order-row__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.delay-dialog {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.delay-dialog__summary {
  margin: 0;
  padding: var(--space-3);
  border-radius: var(--radius-md);
  background: var(--canvas);
  font-size: var(--fs-13);
  color: var(--ink);
}
.delay-dialog__summary span {
  color: var(--muted);
  font-size: var(--fs-12);
}
.delay-dialog__field {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.delay-dialog__label {
  font-size: var(--fs-13);
  font-weight: var(--fw-semibold);
  color: var(--ink);
}
.delay-presets {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--space-2);
}
.delay-presets button {
  min-height: 38px;
  border-radius: var(--radius-md);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--ink);
  font-size: var(--fs-13);
  font-weight: var(--fw-medium);
}
.delay-presets button.is-active {
  background: var(--forest);
  border-color: var(--forest);
  color: var(--white);
  font-weight: var(--fw-semibold);
}
.delay-presets button:disabled {
  opacity: 0.45;
}
.delay-reasons {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.delay-reasons button {
  padding: 5px 11px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--line);
  background: var(--canvas);
  color: var(--muted);
  font-size: var(--fs-12);
}
.delay-reasons button.is-active {
  background: var(--brand-50);
  border-color: var(--forest);
  color: var(--forest);
  font-weight: var(--fw-medium);
}
.refund-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
  padding: 10px 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--warning-line);
  background: var(--warning-100);
}
.refund-banner--rejected {
  border-color: var(--danger-line);
  background: var(--danger-100);
}
.refund-banner__copy {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  color: var(--warning-600);
  font-size: var(--fs-13);
}
.refund-banner--rejected .refund-banner__copy {
  color: var(--danger-600);
}
.refund-banner__copy div {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.refund-banner__copy span {
  font-size: var(--fs-12);
  color: var(--ink);
}
.refund-banner__actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.refund-outline-btn {
  color: var(--danger-600);
  border-color: var(--danger-line);
}
.refund-outline-btn:hover {
  background: var(--danger-100);
  border-color: var(--danger-600);
  color: var(--danger-600);
}
.refund-dialog__origin {
  margin: 0;
  padding: 8px 12px;
  border-radius: var(--radius-md);
  background: var(--warning-100);
  border: 1px solid var(--warning-line);
  font-size: var(--fs-13);
  color: var(--ink);
}
.pay-pending-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--warning-line);
  background: var(--warning-100);
  color: var(--warning-600);
  font-size: var(--fs-12);
}
.pay-pending-bar strong {
  font-variant-numeric: tabular-nums;
  color: var(--ink);
}
.pay-dialog-methods {
  display: grid;
  grid-template-columns: 1fr;
  gap: var(--space-2);
}
.pay-dialog-methods button {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--ink);
  text-align: left;
}
.pay-dialog-methods button small {
  color: var(--muted);
  font-size: var(--fs-12);
}
.pay-dialog-methods button.is-active {
  background: var(--brand-50);
  border-color: var(--forest);
  color: var(--forest);
}

/* 空订单页的真实菜品推荐：补足图片与内容密度 */
.suggest-strip {
  margin-top: var(--space-2);
  padding: var(--space-5);
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-2);
}
.suggest-strip__head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--space-4);
  margin-bottom: var(--space-4);
}
.suggest-strip__head h3 {
  margin: 0 0 4px;
  font-size: var(--fs-18);
  font-weight: var(--fw-semibold);
  color: var(--ink);
}
.suggest-strip__head p {
  margin: 0;
  font-size: var(--fs-13);
  color: var(--muted);
}
.suggest-card:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.suggest-strip__grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--space-3);
}
.suggest-card {
  display: flex;
  flex-direction: column;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  overflow: hidden;
  background: var(--gray-50);
  text-align: left;
  cursor: pointer;
  transition:
    transform var(--dur-base) var(--ease-out),
    box-shadow var(--dur-base) var(--ease-out);
}
.suggest-card:hover {
  transform: translateY(-2px);
  box-shadow: var(--shadow-3);
}
.suggest-card img {
  width: 100%;
  height: 124px;
  object-fit: cover;
  background: var(--gray-100);
}
.suggest-card__body {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: var(--space-3);
}
.suggest-card strong {
  font-size: var(--fs-13);
  color: var(--ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
@media (max-width: 760px) {
  .suggest-strip__grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .suggest-strip__head {
    align-items: flex-start;
    flex-direction: column;
  }
}
@media (max-width: 680px) {
  .order-row__body {
    flex-wrap: wrap;
  }
  .order-row__desc {
    flex-basis: 100%;
    white-space: normal;
  }
  .prep-timer__delay {
    margin-left: 0;
  }
  .delay-presets {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
