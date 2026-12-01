<script>
import OrderShell from '@/components/order/OrderShell.vue'
import { ElMessage } from 'element-plus'
import { ordersApi } from '@/api/orders'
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
import { mealLabel, resolveDishImage } from '@/components/dishes/dish-meta'
import AppIcon from '@/components/ui/AppIcon.vue'
import PriceTag from '@/components/ui/PriceTag.vue'
import StatusTag from '@/components/ui/StatusTag.vue'
import OrderStatusFlow from '@/components/ui/OrderStatusFlow.vue'
import PickupCode from '@/components/ui/PickupCode.vue'

export default {
  components: { OrderShell, AppIcon, PriceTag, StatusTag, OrderStatusFlow, PickupCode },
  data: () => ({
    order: null,
    loading: true,
    errorMsg: '',
    actionError: '',
    acting: false,
    now: Date.now(),
    delayDialogOpen: false,
    delayMinutes: 10,
    delayReason: DELAY_REASON_PRESETS[0],
    delaySubmitting: false,
    delayError: '',
    refundDialogOpen: false,
    refundMode: 'request',
    refundStallId: '',
    refundStallName: '',
    refundAmountTarget: 0,
    refundOriginReason: '',
    refundReason: '',
    refundSubmitting: false,
    refundError: '',
    payMethod: 'campus_card',
    PAYMENT_METHODS,
    PAYMENT_METHOD_LABEL,
    DELAY_MINUTES_OPTIONS,
    DELAY_REASON_PRESETS,
    STATUS_LABEL,
    STATUS_TYPE,
  }),
  computed: {
    user: () => useUserStore(),
    isStudentMultiStall() {
      return !this.user.isMerchant && this.order?.isMultiStall && this.order?.subOrders?.length > 1
    },
    delayRemainingCap() {
      const used = Number(this.order?.delayMinutesTotal) || 0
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
      return ['已核实未取餐，同意全额原路退回', '档口核实无误，同意退款']
    },
    refundConfirmLabel() {
      const amount = this.refundAmountTarget ? `¥${Number(this.refundAmountTarget).toFixed(2)}` : ''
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
  watch: { '$route.params.id': { immediate: true, handler: 'load' } },
  mounted() {
    this._stopSync = startLiveSync(() => this.refreshSilent(), { interval: 4000 })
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
    mealLabel,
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
      const id = this.$route.params.id
      this.loading = true
      this.order = null
      this.errorMsg = this.actionError = ''
      try {
        const order = await ordersApi.detail(id)
        if (id === this.$route.params.id) this.order = order
      } catch (error) {
        if (id === this.$route.params.id) this.errorMsg = requestMessage(error, '订单加载失败。')
      } finally {
        if (id === this.$route.params.id) this.loading = false
      }
    },
    async refreshSilent() {
      const id = this.$route.params.id
      if (
        this.loading ||
        this.acting ||
        this.delaySubmitting ||
        this.refundSubmitting ||
        !this.user.isAuthenticated ||
        !this.order ||
        !id
      )
        return
      if (['completed', 'refunded'].includes(this.order.status)) return
      const latest = await ordersApi.detail(id)
      if (id === this.$route.params.id && latest) this.order = latest
    },
    async save(dishId, stars, stallId = '') {
      if (!this.order || this.acting) return
      const id = this.order.id
      this.acting = true
      this.actionError = ''
      try {
        const updated = dishId
          ? await ordersApi.rate(id, dishId, stars)
          : await ordersApi.confirm(id, stallId)
        if (id !== this.$route.params.id) return
        this.order = updated
        ElMessage.success(dishId ? '评价已保存' : '已确认取餐，祝你用餐愉快')
        try {
          const latest = await ordersApi.detail(id)
          if (id === this.$route.params.id) this.order = latest
        } catch (error) {
          if (id === this.$route.params.id)
            this.actionError =
              '已保存。' + requestMessage(error, '最新订单暂时无法读取，请刷新查看。')
        }
      } catch (error) {
        if (id === this.$route.params.id) this.actionError = requestMessage(error)
      } finally {
        this.acting = false
      }
    },
    async advanceMerchant() {
      if (!this.order || this.acting) return
      const id = this.order.id
      this.acting = true
      this.actionError = ''
      try {
        const updated = await ordersApi.advance(id)
        if (id === this.$route.params.id) this.order = updated
        ElMessage.success('订单状态已更新')
      } catch (error) {
        if (id === this.$route.params.id) this.actionError = requestMessage(error)
      } finally {
        this.acting = false
      }
    },
    openDelayDialog() {
      if (!this.order) return
      const cap = this.delayRemainingCap
      this.delayMinutes = DELAY_MINUTES_OPTIONS.find((m) => m <= cap) || Math.min(5, cap) || 5
      this.delayReason = this.order.delayReason || DELAY_REASON_PRESETS[0]
      this.delayError = ''
      this.delayDialogOpen = true
    },
    async submitDelay() {
      if (!this.order || this.delaySubmitting) return
      const id = this.order.id
      this.delaySubmitting = true
      this.delayError = ''
      try {
        const updated = await ordersApi.delay(id, {
          minutes: Number(this.delayMinutes),
          reason: this.delayReason.trim(),
        })
        if (id === this.$route.params.id) this.order = updated
        ElMessage.success(`已申请延时 +${this.delayMinutes} 分钟，学生端将同步更新`)
        this.delayDialogOpen = false
      } catch (error) {
        this.delayError = requestMessage(error, '延时申请失败，请稍后重试。')
      } finally {
        this.delaySubmitting = false
      }
    },
    openRefundDialog(mode, target = null) {
      if (!this.order) return
      const ref = target || this.order
      this.refundMode = mode
      this.refundStallId = target?.stallId || ''
      this.refundStallName = ref.stallName || this.order.stallName || '档口订单'
      this.refundAmountTarget = Number(ref.total) || 0
      this.refundOriginReason = ref.refundReason || ''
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
      if (!this.order || this.refundSubmitting) return
      const id = this.order.id
      this.refundSubmitting = true
      this.refundError = ''
      const reason = this.refundReason.trim()
      try {
        let updated
        if (this.refundMode === 'request') {
          updated = await ordersApi.requestRefund(id, {
            stallId: this.refundStallId,
            reason,
          })
          ElMessage.success('退款申请已提交，请等待档口处理')
        } else if (this.refundMode === 'direct') {
          updated = await ordersApi.directRefund(id, { reason })
          ElMessage.success('已办理退款，金额将原路退回学生账户')
        } else if (this.refundMode === 'approve') {
          updated = await ordersApi.approveRefund(id, { reason })
          ElMessage.success('已同意退款，订单状态已更新为已退款')
        } else if (this.refundMode === 'reject') {
          updated = await ordersApi.rejectRefund(id, { reason })
          ElMessage.success('已拒绝退款申请并通知学生')
        }
        if (id === this.$route.params.id && updated) this.order = updated
        this.refundDialogOpen = false
      } catch (error) {
        this.refundError = requestMessage(error, '退款操作失败，请稍后重试。')
      } finally {
        this.refundSubmitting = false
      }
    },
    async cancelRefundRequest(stallId = '') {
      if (!this.order || this.acting) return
      const id = this.order.id
      this.acting = true
      this.actionError = ''
      try {
        const updated = await ordersApi.cancelRefund(id, stallId)
        if (id === this.$route.params.id) this.order = updated
        ElMessage.success('已撤回退款申请')
      } catch (error) {
        if (id === this.$route.params.id) this.actionError = requestMessage(error)
      } finally {
        this.acting = false
      }
    },
    async payNow() {
      if (!this.order || this.acting) return
      const id = this.order.id
      this.acting = true
      this.actionError = ''
      try {
        const updated = await ordersApi.pay(id, this.payMethod)
        if (id === this.$route.params.id) this.order = updated
        ElMessage.success('支付成功，档口已开始备餐并生成取餐码')
      } catch (error) {
        if (id === this.$route.params.id) this.actionError = requestMessage(error)
      } finally {
        this.acting = false
      }
    },
    async cancelUnpaid() {
      if (!this.order || this.acting) return
      const id = this.order.id
      this.acting = true
      this.actionError = ''
      try {
        const updated = await ordersApi.cancel(id, '未支付主动取消订单')
        if (id === this.$route.params.id) this.order = updated
        ElMessage.success('已取消该待支付订单')
      } catch (error) {
        if (id === this.$route.params.id) this.actionError = requestMessage(error)
      } finally {
        this.acting = false
      }
    },
  },
}
</script>

<template>
  <OrderShell>
    <div class="order-detail-page">
      <button type="button" class="back-link" @click="$router.push('/orders')">
        <AppIcon name="ArrowLeft" :size="17" /> 返回订单列表
      </button>

      <div v-if="loading" class="loading-block">正在加载订单…</div>

      <div v-else-if="errorMsg || !order" class="error-block" role="alert">
        <AppIcon name="CircleAlert" :size="22" />
        <p>{{ errorMsg || '未找到这笔订单' }}</p>
        <el-button @click="load">重试</el-button>
      </div>

      <template v-else>
        <div class="detail-head">
          <div>
            <h1>{{ STATUS_LABEL[order.status] || '订单' }}</h1>
            <p>
              订单号 {{ order.id }} · {{ formatTime(order.createdAt) }}
              <template v-if="order.paymentMethod && PAYMENT_METHOD_LABEL[order.paymentMethod]">
                · {{ PAYMENT_METHOD_LABEL[order.paymentMethod] }}
              </template>
              <template v-if="user.isMerchant && order.ownStall && order.isMultiStall">
                · 跨档口合单（仅本档口出货）
              </template>
              <template v-else-if="isStudentMultiStall">
                · 共 {{ order.subOrders.length }} 个档口分别出餐
              </template>
            </p>
          </div>
          <span class="detail-head__meal">{{ mealLabel(order.meal) }}</span>
        </div>

        <p v-if="actionError" class="error-block" role="alert">{{ actionError }}</p>

        <!-- 待支付卡片（单档口与跨档口合单统一在此支付或取消） -->
        <section
          v-if="order.status === 'pending'"
          class="detail-card pay-pending-card"
          data-testid="detail-pay-card"
        >
          <div class="pay-pending-card__head">
            <AppIcon name="Wallet" :size="18" />
            <div>
              <h2>{{ user.isMerchant ? '订单待学生支付' : '等待完成模拟支付' }}</h2>
              <p v-if="payTimerOf(order)">
                <template v-if="!user.isMerchant">
                  支付剩余 <strong>{{ payTimerOf(order).text }}</strong>（{{
                    payTimerOf(order).deadlineText
                  }}
                  前），支付后立即生成取餐码并通知档口备餐
                </template>
                <template v-else>
                  学生尚未支付，完成支付后将自动生成取餐码并进入本档口备餐倒计时
                </template>
              </p>
            </div>
          </div>

          <template v-if="!user.isMerchant">
            <div class="pay-detail-methods" role="group" aria-label="选择模拟支付方式">
              <button
                v-for="method in PAYMENT_METHODS"
                :key="method.key"
                type="button"
                :disabled="acting"
                :aria-pressed="payMethod === method.key"
                :class="{ 'is-active': payMethod === method.key }"
                @click="payMethod = method.key"
              >
                <strong>{{ method.label }}</strong>
                <small>{{ method.note }}</small>
              </button>
            </div>
            <div class="pickup-action pickup-action--row">
              <el-button
                plain
                data-testid="detail-cancel-unpaid-btn"
                :disabled="acting"
                @click="cancelUnpaid"
              >
                取消订单
              </el-button>
              <el-button
                type="primary"
                round
                data-testid="detail-pay-now-btn"
                :loading="acting"
                @click="payNow"
              >
                <AppIcon name="Wallet" :size="16" /> 立即支付 ¥{{ Number(order.total).toFixed(2) }}
              </el-button>
            </div>
          </template>
        </section>

        <!-- 学生视角：跨档口合单，按档口展示独立出货卡 -->
        <template v-if="isStudentMultiStall">
          <section
            v-for="sub in order.subOrders"
            :key="sub.stallId"
            class="detail-card suborder-card"
            :data-testid="`suborder-${sub.stallId}`"
          >
            <div class="suborder-card__head">
              <div class="suborder-card__title">
                <AppIcon name="Store" :size="18" />
                <div>
                  <h2>{{ sub.stallName }}</h2>
                  <span>{{ sub.window }}</span>
                </div>
              </div>
              <StatusTag
                :type="STATUS_TYPE[sub.status] || 'info'"
                :text="STATUS_LABEL[sub.status] || sub.status"
                size="sm"
                dot
              />
            </div>

            <OrderStatusFlow
              :status="sub.status"
              :refund-amount="sub.refundAmount || sub.total"
              :refund-reason="sub.refundReason"
              :refund-note="sub.refundNote"
              :cancelled-unpaid="Boolean(sub.cancelledUnpaid)"
              compact
            />

            <div
              v-if="sub.refundStatus === 'requested'"
              class="detail-refund-box detail-refund-box--pending"
              :data-testid="`suborder-refund-pending-${sub.stallId}`"
            >
              <div>
                <strong>本档口退款申请审核中</strong>
                <span>原因：{{ sub.refundReason || '临时变更计划' }}</span>
              </div>
              <el-button
                size="small"
                plain
                :loading="acting"
                @click="cancelRefundRequest(sub.stallId)"
              >
                撤回申请
              </el-button>
            </div>
            <div
              v-else-if="
                sub.refundStatus === 'rejected' && !['completed', 'refunded'].includes(sub.status)
              "
              class="detail-refund-box detail-refund-box--rejected"
            >
              <div>
                <strong>本档口退款申请未通过</strong>
                <span>商家说明：{{ sub.refundNote || '餐品已进入出餐流程，暂无法退款' }}</span>
              </div>
            </div>

            <div
              v-if="sub.status === 'preparing' && countdownOf(sub)"
              class="detail-countdown"
              :class="`detail-countdown--${countdownOf(sub).tone}`"
            >
              <AppIcon name="Timer" :size="16" />
              <div class="detail-countdown__text">
                <strong>
                  {{
                    countdownOf(sub).overdue
                      ? `已超出预计时间 ${countdownOf(sub).text}`
                      : `备餐倒计时 ${countdownOf(sub).text}`
                  }}
                </strong>
                <span>
                  预计 {{ countdownOf(sub).deadlineText }} 前可取
                  <template v-if="countdownOf(sub).delayMinutesTotal > 0">
                    · 商家已申请延时 +{{ countdownOf(sub).delayMinutesTotal }} 分钟（{{
                      countdownOf(sub).delayReason
                    }}）
                  </template>
                </span>
              </div>
            </div>

            <div
              v-if="sub.pickupCode && ['preparing', 'ready'].includes(sub.status)"
              class="suborder-pickup"
            >
              <PickupCode :code="sub.pickupCode" :window="sub.window" :eta="sub.eta" size="sm" />
            </div>

            <div
              v-if="['preparing', 'ready'].includes(sub.status)"
              class="pickup-action pickup-action--row"
            >
              <el-button
                v-if="sub.refundStatus !== 'requested'"
                plain
                class="refund-outline-btn"
                :data-testid="`suborder-refund-btn-${sub.stallId}`"
                :disabled="acting"
                @click="openRefundDialog('request', sub)"
              >
                <AppIcon name="Undo2" :size="15" /> 申请本档口退款
              </el-button>
              <el-button
                v-if="sub.status === 'ready' && sub.refundStatus !== 'requested'"
                type="primary"
                round
                :loading="acting"
                @click="save(null, null, sub.stallId)"
              >
                <AppIcon name="PackageCheck" :size="16" /> 确认「{{ sub.stallName }}」已取餐
              </el-button>
            </div>

            <div class="suborder-items">
              <div v-for="item in sub.items" :key="item.dishId" class="detail-line">
                <img :src="image(item.image)" :alt="item.name" class="detail-line__img" />
                <div class="detail-line__info">
                  <strong>{{ item.name }}</strong>
                  <span>¥{{ item.price.toFixed(2) }} × {{ item.qty }}</span>
                </div>
                <strong class="detail-line__sum">¥{{ (item.price * item.qty).toFixed(2) }}</strong>
              </div>
              <div class="suborder-subtotal">
                <span>本档口小计</span>
                <PriceTag :value="sub.total" size="sm" />
              </div>
            </div>

            <div v-if="sub.status === 'completed'" class="suborder-ratings">
              <h3>评价本档口菜品</h3>
              <fieldset
                v-for="item in sub.items"
                :key="item.dishId"
                class="rating-line"
                :disabled="acting"
              >
                <legend>{{ item.name }}</legend>
                <div class="rating-options">
                  <button
                    v-for="stars in 5"
                    :key="stars"
                    type="button"
                    :aria-label="`${item.name} ${stars} 星`"
                    :aria-pressed="order.ratings?.[item.dishId] === stars"
                    :class="{ filled: stars <= (order.ratings?.[item.dishId] || 0) }"
                    @click="save(item.dishId, stars)"
                  >
                    <span aria-hidden="true">★</span>
                  </button>
                  <span aria-live="polite">{{
                    order.ratings?.[item.dishId]
                      ? `已评 ${order.ratings[item.dishId]} 星`
                      : '请选择星级'
                  }}</span>
                </div>
              </fieldset>
            </div>
          </section>

          <section class="detail-card">
            <div class="detail-total detail-total--plain">
              <span>全单实付合计</span>
              <PriceTag :value="order.total" size="lg" />
            </div>
          </section>
        </template>

        <!-- 单档口订单或商家视角（商家只看本档口负责出货的部分） -->
        <template v-else>
          <section class="detail-card status-card">
            <OrderStatusFlow
              :status="order.status"
              :refund-amount="order.refundAmount || order.total"
              :refund-reason="order.refundReason"
              :refund-note="order.refundNote"
              :cancelled-unpaid="Boolean(order.cancelledUnpaid)"
            />

            <div
              v-if="order.refundStatus === 'requested' && (!user.isMerchant || order.ownStall)"
              class="detail-refund-box detail-refund-box--pending"
              data-testid="detail-refund-pending"
            >
              <div>
                <strong>{{
                  user.isMerchant ? '学生已提交退款申请（待处理）' : '退款申请审核中'
                }}</strong>
                <span>原因：{{ order.refundReason || '临时变更计划' }}</span>
              </div>
              <div v-if="user.isMerchant && order.ownStall" class="detail-refund-box__actions">
                <el-button size="small" plain @click="openRefundDialog('reject')">
                  拒绝退款
                </el-button>
                <el-button size="small" type="danger" @click="openRefundDialog('approve')">
                  同意退款
                </el-button>
              </div>
              <el-button
                v-else-if="!user.isMerchant"
                size="small"
                plain
                :loading="acting"
                @click="cancelRefundRequest()"
              >
                撤回退款
              </el-button>
            </div>
            <div
              v-else-if="
                order.refundStatus === 'rejected' &&
                !['completed', 'refunded'].includes(order.status) &&
                (!user.isMerchant || order.ownStall)
              "
              class="detail-refund-box detail-refund-box--rejected"
            >
              <div>
                <strong>退款申请未通过</strong>
                <span>商家说明：{{ order.refundNote || '餐品已进入出餐流程，暂无法退款' }}</span>
              </div>
            </div>

            <div
              v-if="['pending', 'preparing'].includes(order.status) && countdownOf(order)"
              class="detail-countdown"
              :class="`detail-countdown--${countdownOf(order).tone}`"
              data-testid="detail-prep-countdown"
            >
              <AppIcon name="Timer" :size="16" />
              <div class="detail-countdown__text">
                <strong>
                  {{
                    countdownOf(order).overdue
                      ? `已超出预计出餐时间 ${countdownOf(order).text}`
                      : `备餐倒计时 ${countdownOf(order).text}`
                  }}
                </strong>
                <span>
                  预计 {{ countdownOf(order).deadlineText }} 前出餐
                  <template v-if="countdownOf(order).delayMinutesTotal > 0">
                    · 已延时 +{{ countdownOf(order).delayMinutesTotal }} 分钟（{{
                      countdownOf(order).delayReason
                    }}）
                  </template>
                </span>
              </div>
            </div>

            <div
              v-if="['preparing', 'ready'].includes(order.status) && !user.isMerchant"
              class="pickup-action pickup-action--row"
            >
              <el-button
                v-if="order.refundStatus !== 'requested'"
                plain
                class="refund-outline-btn"
                data-testid="detail-request-refund-btn"
                :disabled="acting"
                @click="openRefundDialog('request')"
              >
                <AppIcon name="Undo2" :size="15" /> 申请退款
              </el-button>
              <el-button
                v-if="order.status === 'ready' && order.refundStatus !== 'requested'"
                type="primary"
                round
                :loading="acting"
                @click="save()"
              >
                <AppIcon name="PackageCheck" :size="16" /> 我已取餐
              </el-button>
            </div>

            <div
              v-if="
                user.isMerchant &&
                order.ownStall &&
                ['preparing', 'ready'].includes(order.status) &&
                order.refundStatus !== 'requested'
              "
              class="pickup-action pickup-action--row"
            >
              <el-button
                v-if="order.status === 'preparing'"
                plain
                :disabled="acting || delayRemainingCap <= 0"
                @click="openDelayDialog"
              >
                <AppIcon name="Clock3" :size="15" /> 申请延时
              </el-button>
              <el-button
                plain
                class="refund-outline-btn"
                :disabled="acting"
                @click="openRefundDialog('direct')"
              >
                <AppIcon name="Undo2" :size="15" /> 直接退款
              </el-button>
              <el-button type="primary" :loading="acting" @click="advanceMerchant">
                {{ { preparing: '通知取餐', ready: '完成交付' }[order.status] }}
              </el-button>
            </div>
          </section>

          <section
            v-if="order.pickupCode && ['preparing', 'ready'].includes(order.status)"
            class="detail-card"
          >
            <PickupCode
              :code="order.pickupCode"
              :window="order.window"
              :eta="order.eta"
              size="lg"
            />
          </section>

          <section class="detail-card">
            <h3 class="detail-card__title">
              {{ user.isMerchant && order.isMultiStall ? '本档口出货明细' : '菜品明细' }}
            </h3>
            <div v-for="item in order.items" :key="item.dishId" class="detail-line">
              <img :src="image(item.image)" :alt="item.name" class="detail-line__img" />
              <div class="detail-line__info">
                <strong>{{ item.name }}</strong>
                <span>¥{{ item.price.toFixed(2) }} × {{ item.qty }}</span>
              </div>
              <strong class="detail-line__sum">¥{{ (item.price * item.qty).toFixed(2) }}</strong>
            </div>
            <div class="detail-total">
              <span>{{
                user.isMerchant && order.isMultiStall ? '本档口应收小计' : '实付合计'
              }}</span>
              <PriceTag :value="order.total" size="lg" />
            </div>
          </section>

          <section v-if="order.status === 'completed' && !user.isMerchant" class="detail-card">
            <h2 class="detail-card__title">给这一餐打分</h2>
            <fieldset
              v-for="item in order.items"
              :key="item.dishId"
              class="rating-line"
              :disabled="acting"
            >
              <legend>{{ item.name }}</legend>
              <div class="rating-options">
                <button
                  v-for="stars in 5"
                  :key="stars"
                  type="button"
                  :aria-label="`${item.name} ${stars} 星`"
                  :aria-pressed="order.ratings?.[item.dishId] === stars"
                  :class="{ filled: stars <= (order.ratings?.[item.dishId] || 0) }"
                  @click="save(item.dishId, stars)"
                >
                  <span aria-hidden="true">★</span>
                </button>
                <span aria-live="polite">{{
                  order.ratings?.[item.dishId]
                    ? `已评 ${order.ratings[item.dishId]} 星`
                    : '请选择星级'
                }}</span>
              </div>
            </fieldset>
          </section>
        </template>

        <section v-if="order.remark" class="detail-card remark-card">
          <h3 class="detail-card__title">口味备注</h3>
          <p>{{ order.remark }}</p>
        </section>
      </template>
    </div>

    <el-dialog
      v-model="delayDialogOpen"
      title="申请备餐延时"
      width="min(460px, calc(100% - 32px))"
      destroy-on-close
      :close-on-click-modal="!delaySubmitting"
    >
      <div v-if="order" class="delay-dialog">
        <p class="delay-dialog__summary">
          <strong>{{ order.stallName }}</strong> · 订单 {{ order.id }}
          <span>（还可延时最多 {{ delayRemainingCap }} 分钟）</span>
        </p>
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
      <div v-if="order" class="delay-dialog">
        <p class="delay-dialog__summary">
          <strong>{{ refundStallName }}</strong> · 订单 {{ order.id }}
          <span>（涉及金额 ¥{{ refundAmountTarget.toFixed(2) }}）</span>
        </p>
        <p
          v-if="['approve', 'reject'].includes(refundMode) && refundOriginReason"
          class="refund-dialog__origin"
        >
          学生退款原因：<strong>{{ refundOriginReason }}</strong>
        </p>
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
        <p v-if="refundError" class="form-error" role="alert">
          <AppIcon name="CircleAlert" :size="16" />{{ refundError }}
        </p>
      </div>
      <template #footer>
        <el-button :disabled="refundSubmitting" @click="refundDialogOpen = false">取消</el-button>
        <el-button
          :type="refundMode === 'reject' ? 'primary' : 'danger'"
          :loading="refundSubmitting"
          data-testid="detail-confirm-refund-btn"
          @click="submitRefundAction"
        >
          {{ refundConfirmLabel }}
        </el-button>
      </template>
    </el-dialog>
  </OrderShell>
</template>

<style scoped>
.rating-line {
  border: 0;
  padding: 0;
  margin: 12px 0;
}
.rating-line legend {
  color: var(--ink);
  font-weight: 600;
}
.rating-options {
  display: flex;
  align-items: center;
  gap: 2px;
}
.rating-options button {
  background: transparent;
  color: var(--muted);
  border: 1px solid transparent;
  border-radius: 8px;
  font-size: 24px;
  width: 38px;
  height: 40px;
}
.rating-options button.filled {
  color: #88540d;
  background: var(--warning-100);
}
.rating-options span[aria-live] {
  color: var(--muted);
  margin-left: 8px;
  font-size: 13px;
}

.order-detail-page {
  max-width: 820px;
  margin: 0 auto;
  padding-bottom: var(--space-8);
}
.back-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 0;
  background: transparent;
  color: var(--muted);
  font-size: var(--fs-13);
  padding: 0;
  margin: var(--space-2) 0 var(--space-5);
}
.back-link:hover {
  color: var(--forest);
}
.loading-block,
.error-block {
  display: grid;
  place-items: center;
  gap: var(--space-3);
  padding: var(--space-9);
  color: var(--muted);
  font-size: var(--fs-14);
}
.error-block {
  color: var(--danger-600);
}
.detail-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
  margin-bottom: var(--space-5);
}
.detail-head h1 {
  margin: 0 0 6px;
  font-size: var(--fs-24);
  color: var(--ink);
}
.detail-head p {
  margin: 0;
  font-size: var(--fs-13);
  color: var(--muted);
}
.detail-head__meal {
  padding: 6px 14px;
  border-radius: var(--radius-pill);
  background: var(--brand-50);
  color: var(--forest);
  font-size: var(--fs-12);
  font-weight: var(--fw-medium);
  flex-shrink: 0;
}
.detail-card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  padding: var(--space-5);
  margin-bottom: var(--space-4);
  box-shadow: var(--shadow-2);
}
.status-card {
  padding: var(--space-5) var(--space-5) var(--space-4);
}
.detail-countdown {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
  margin-top: var(--space-4);
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-lg);
  background: var(--brand-50);
  border: 1px solid var(--brand-200);
  color: var(--forest);
}
.detail-countdown--warning {
  background: var(--warning-100);
  border-color: var(--warning-line);
  color: var(--warning-600);
}
.detail-countdown--danger {
  background: var(--danger-100);
  border-color: var(--danger-line);
  color: var(--danger-600);
}
.detail-countdown__text {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.detail-countdown__text strong {
  font-size: var(--fs-14);
  font-variant-numeric: tabular-nums;
}
.detail-countdown__text span {
  font-size: var(--fs-12);
  color: var(--muted);
}
.pickup-action {
  display: flex;
  justify-content: center;
  margin-top: var(--space-4);
  padding-top: var(--space-4);
  border-top: 1px solid var(--line);
}
.pickup-action--row {
  gap: var(--space-3);
  flex-wrap: wrap;
}
.suborder-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  margin-bottom: var(--space-3);
  padding-bottom: var(--space-3);
  border-bottom: 1px solid var(--line);
}
.suborder-card__title {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  color: var(--forest);
}
.suborder-card__title h2 {
  margin: 0;
  font-size: var(--fs-16);
  color: var(--ink);
}
.suborder-card__title span {
  font-size: var(--fs-12);
  color: var(--muted);
}
.suborder-pickup {
  margin-top: var(--space-4);
}
.suborder-items {
  margin-top: var(--space-4);
  padding-top: var(--space-3);
  border-top: 1px solid var(--line);
}
.suborder-subtotal {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-top: var(--space-3);
  padding-top: var(--space-3);
  border-top: 1px dashed var(--line);
  font-size: var(--fs-13);
  color: var(--muted);
}
.suborder-ratings {
  margin-top: var(--space-4);
  padding-top: var(--space-4);
  border-top: 1px solid var(--line);
}
.suborder-ratings h3 {
  margin: 0 0 var(--space-2);
  font-size: var(--fs-14);
  color: var(--ink);
}
.detail-card__title {
  margin: 0 0 var(--space-4);
  font-size: var(--fs-16);
  color: var(--ink);
}
.detail-line {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) 0;
}
.detail-line__img {
  width: 56px;
  height: 56px;
  object-fit: cover;
  border-radius: var(--radius-md);
  background: var(--gray-100);
}
.detail-line__info {
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex: 1;
}
.detail-line__info strong {
  font-size: var(--fs-14);
  color: var(--ink);
}
.detail-line__info span {
  font-size: var(--fs-12);
  color: var(--muted);
}
.detail-line__sum {
  font-size: var(--fs-14);
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}
.detail-total {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  border-top: 1px solid var(--line);
  margin-top: var(--space-3);
  padding-top: var(--space-4);
  font-size: var(--fs-14);
  color: var(--ink);
  font-weight: var(--fw-medium);
}
.detail-total--plain {
  border-top: 0;
  margin-top: 0;
  padding-top: 0;
}
.remark-card p {
  margin: 0;
  color: var(--muted);
  font-size: var(--fs-13);
}
.delay-dialog {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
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
}
.delay-presets button.is-active {
  background: var(--forest);
  border-color: var(--forest);
  color: var(--white);
  font-weight: var(--fw-semibold);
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
.detail-refund-box {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
  margin-top: var(--space-3);
  padding: 10px 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--warning-line);
  background: var(--warning-100);
}
.detail-refund-box--rejected {
  border-color: var(--danger-line);
  background: var(--danger-100);
}
.detail-refund-box > div:first-child {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.detail-refund-box strong {
  font-size: var(--fs-13);
  color: var(--warning-600);
}
.detail-refund-box--rejected strong {
  color: var(--danger-600);
}
.detail-refund-box span {
  font-size: var(--fs-12);
  color: var(--ink);
}
.detail-refund-box__actions {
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
.pay-pending-card {
  border-color: var(--warning-line);
  background: linear-gradient(180deg, var(--warning-100) 0%, var(--surface) 58%);
}
.pay-pending-card__head {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
  color: var(--warning-600);
}
.pay-pending-card__head h2 {
  margin: 0 0 4px;
  font-size: var(--fs-16);
  color: var(--ink);
}
.pay-pending-card__head p {
  margin: 0;
  font-size: var(--fs-13);
  color: var(--muted);
}
.pay-pending-card__head strong {
  color: var(--warning-600);
  font-variant-numeric: tabular-nums;
}
.pay-detail-methods {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-2);
  margin-top: var(--space-4);
}
.pay-detail-methods button {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--ink);
  text-align: left;
}
.pay-detail-methods button small {
  font-size: var(--fs-11);
  color: var(--muted);
}
.pay-detail-methods button.is-active {
  background: var(--brand-50);
  border-color: var(--forest);
  color: var(--forest);
}
@media (max-width: 600px) {
  .pay-detail-methods {
    grid-template-columns: 1fr;
  }
}
</style>
