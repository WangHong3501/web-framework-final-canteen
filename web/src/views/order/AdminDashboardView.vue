<script>
import OrderShell from '@/components/order/OrderShell.vue'
import '@/styles/admin-dashboard.css'
import { ordersApi } from '@/api/orders'
import { requestMessage } from '@/api/http'
import { useUserStore } from '@/stores/user'
import { startLiveSync } from '@/utils/live-sync'
import AppIcon from '@/components/ui/AppIcon.vue'
import SectionPanel from '@/components/ui/SectionPanel.vue'
import PriceTag from '@/components/ui/PriceTag.vue'
import StatusTag from '@/components/ui/StatusTag.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import { dishesApi } from '@/api/dishes'
import { resolveDishImage } from '@/components/dishes/dish-meta'
import { STATUS_LABEL, STATUS_TYPE } from '@/shared/order'
const STATUS_ORDER = ['pending', 'preparing', 'ready', 'completed', 'refunded']

function dateKey(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`
}

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100
}

function toCents(value) {
  return Math.round((Number(value) || 0) * 100)
}

export default {
  components: { OrderShell, AppIcon, SectionPanel, PriceTag, StatusTag, EmptyState },
  data: () => ({
    orders: [],
    dishes: [],
    period: 'today',
    loading: true,
    errorMsg: '',
    assetBase: import.meta.env.BASE_URL,
  }),
  computed: {
    user: () => useUserStore(),
    validAllOrders() {
      return this.orders.filter((order) => !['pending', 'refunded'].includes(order.status))
    },
    todayOrders() {
      const today = dateKey(new Date())
      return this.orders.filter(
        (order) =>
          dateKey(order.createdAt) === today ||
          (!['pending', 'refunded'].includes(order.status) && dateKey(order.updatedAt) === today),
      )
    },
    validTodayOrders() {
      return this.todayOrders.filter((order) => !['pending', 'refunded'].includes(order.status))
    },
    scopedOrders() {
      return this.period === 'all' ? this.validAllOrders : this.validTodayOrders
    },
    allRevenue() {
      const cents = this.validAllOrders.reduce((sum, order) => sum + toCents(order.total), 0)
      return round2(cents / 100)
    },
    allAvgTicket() {
      return this.validAllOrders.length ? round2(this.allRevenue / this.validAllOrders.length) : 0
    },
    scopedRevenue() {
      const cents = this.scopedOrders.reduce((sum, order) => sum + toCents(order.total), 0)
      return round2(cents / 100)
    },
    scopedAvgTicket() {
      return this.scopedOrders.length ? round2(this.scopedRevenue / this.scopedOrders.length) : 0
    },
    activeCount() {
      return this.orders.filter((order) => ['preparing', 'ready'].includes(order.status)).length
    },
    pendingRefundOrders() {
      return this.orders.filter((order) => order.refundStatus === 'requested')
    },
    refundedTotal() {
      const cents = this.orders
        .filter((order) => order.status === 'refunded' && !order.cancelledUnpaid)
        .reduce((sum, order) => sum + toCents(order.refundAmount || order.total), 0)
      return round2(cents / 100)
    },
    ownDishes() {
      const stallId = this.user.user?.stallId
      return stallId ? this.dishes.filter((dish) => dish.stallId === stallId) : this.dishes
    },
    soldOutDishes() {
      return this.ownDishes.filter((dish) => dish.status === 'danger' || dish.soldOut)
    },
    hotDishes() {
      const tally = new Map()
      this.scopedOrders.forEach((order) => {
        ;(order.items || []).forEach((item) => {
          const key = item.dishId || item.name
          const current = tally.get(key) || {
            name: item.name || '未知菜品',
            image: item.image || '',
            qty: 0,
            amountCents: 0,
          }
          const qty = Number(item.qty) || 0
          current.qty += qty
          current.amountCents += toCents(item.price) * qty
          tally.set(key, current)
        })
      })

      const fromOrders = Array.from(tally.values())
        .sort((a, b) => b.qty - a.qty)
        .slice(0, 5)
        .map((item) => ({
          name: item.name,
          image: item.image,
          qty: item.qty,
          amount: round2(item.amountCents / 100),
          fallback: false,
        }))
      if (fromOrders.length) return fromOrders

      // 今日还没有订单时，用菜品自身的历史销量做参考，避免面板空白。
      return this.ownDishes
        .filter((dish) => Number(dish.sales) > 0)
        .sort((a, b) => Number(b.sales) - Number(a.sales))
        .slice(0, 5)
        .map((dish) => ({
          name: dish.name,
          image: dish.image,
          qty: Number(dish.sales),
          amount: round2((toCents(dish.price) * Number(dish.sales)) / 100),
          fallback: true,
        }))
    },
    hotSubtitle() {
      if (this.hotDishes.some((item) => item.fallback))
        return this.period === 'all'
          ? '暂无有效订单，展示档口历史热销参考'
          : '今日暂无订单，展示档口历史热销参考'
      return this.period === 'all'
        ? '按本档口全部有效订单的菜品销量统计'
        : '按今日有效订单的菜品销量统计'
    },
    heroDish() {
      return this.hotDishes[0] || null
    },
    heroImage() {
      return this.image(this.heroDish?.image)
    },
    statusStats() {
      return STATUS_ORDER.map((key) => {
        const count = this.orders.filter((order) => order.status === key).length
        return {
          key,
          label: STATUS_LABEL[key],
          type: STATUS_TYPE[key],
          count,
          percent: this.orders.length ? Math.round((count / this.orders.length) * 100) : 0,
        }
      })
    },
  },
  mounted() {
    this.load()
    this._stopSync = startLiveSync(() => this.refreshSilent(), { interval: 5000 })
  },
  beforeUnmount() {
    this._stopSync?.()
  },
  methods: {
    image(src) {
      return resolveDishImage(src, this.assetBase)
    },
    async load() {
      this.loading = true
      this.errorMsg = ''
      try {
        const [orders, dishes] = await Promise.all([
          ordersApi.list(),
          dishesApi.list({ stallId: this.user.user.stallId, manage: '1' }),
        ])
        this.orders = orders.filter((order) => order.ownStall)
        this.dishes = dishes
      } catch (error) {
        this.errorMsg = requestMessage(error, '经营数据加载失败，请重试。')
      } finally {
        this.loading = false
      }
    },
    async refreshSilent() {
      const stallId = this.user.user?.stallId
      if (this.loading || !this.user.isAuthenticated || !stallId) return
      const [orders, dishes] = await Promise.all([
        ordersApi.list(),
        dishesApi.list({ stallId, manage: '1' }),
      ])
      if (Array.isArray(orders)) this.orders = orders.filter((order) => order.ownStall)
      if (Array.isArray(dishes)) this.dishes = dishes
    },
  },
}
</script>

<template>
  <OrderShell>
    <div class="dash-page" data-testid="admin-dashboard">
      <div class="order-section-head">
        <div>
          <h1>经营概览</h1>
          <p>{{ user.user?.displayName }} · 今日经营情况与订单动态</p>
        </div>
        <div class="dash-actions">
          <el-button :loading="loading" @click="load">
            <AppIcon name="RefreshCw" :size="16" />刷新数据
          </el-button>
          <el-button @click="$router.push('/orders')">
            <AppIcon name="ReceiptText" :size="16" />订单工作台
          </el-button>
          <el-button type="primary" @click="$router.push('/admin/dishes')">
            <AppIcon name="Store" :size="16" />档口管理
          </el-button>
        </div>
      </div>

      <div v-if="loading" class="dash-loading" role="status" aria-busy="true">
        正在汇总经营数据…
      </div>

      <div v-else-if="errorMsg" class="dash-error" role="alert">
        <AppIcon name="CircleAlert" :size="22" />
        <span>{{ errorMsg }}</span>
        <el-button size="small" @click="load">重试</el-button>
      </div>

      <template v-else>
        <section class="dash-hero">
          <div class="dash-hero__copy">
            <span class="dash-hero__eyebrow">本档口经营</span>
            <h3>{{ ownDishes[0]?.stall || '档口' }}经营看板</h3>
            <p>查看备餐队列、今日与累计营收，以及需要补货的菜品。</p>
          </div>
          <div class="dash-hero__visual">
            <img :src="heroImage" :alt="heroDish?.name || '今日推荐菜品'" />
            <span v-if="heroDish"
              >{{ heroDish.fallback ? '历史热销' : period === 'all' ? '累计热销' : '今日热销' }} ·
              {{ heroDish.name }}</span
            >
          </div>
        </section>

        <div class="dash-metrics-bar">
          <div class="dash-period-switch" role="group" aria-label="营收统计范围">
            <button
              type="button"
              :class="{ 'is-active': period === 'today' }"
              :aria-pressed="period === 'today'"
              @click="period = 'today'"
            >
              今日
            </button>
            <button
              type="button"
              :class="{ 'is-active': period === 'all' }"
              :aria-pressed="period === 'all'"
              @click="period = 'all'"
            >
              全部累计
            </button>
          </div>
          <span class="dash-metrics-hint">
            {{
              period === 'today'
                ? '今日下单或今日处理的有效订单'
                : '本档口全部有效（非退款）订单汇总'
            }}
          </span>
        </div>

        <div
          v-if="pendingRefundOrders.length"
          class="dash-refund-alert"
          role="status"
          data-testid="dash-refund-alert"
        >
          <div class="dash-refund-alert__copy">
            <AppIcon name="Undo2" :size="18" />
            <span>
              当前有 <strong>{{ pendingRefundOrders.length }} 笔</strong> 学生退款申请待本档口处理
            </span>
          </div>
          <el-button
            size="small"
            type="danger"
            plain
            @click="$router.push({ path: '/orders', query: { filter: 'refunded' } })"
          >
            去处理退款
          </el-button>
        </div>

        <section class="dash-metrics" aria-label="经营指标">
          <article class="dash-metric" data-testid="dash-metric-orders">
            <span class="dash-metric__icon"><AppIcon name="ShoppingBag" :size="21" /></span>
            <div class="dash-metric__body">
              <span class="dash-metric__label">{{
                period === 'all' ? '累计订单' : '今日订单'
              }}</span>
              <strong class="dash-metric__value"
                >{{ scopedOrders.length }}<small> 笔</small></strong
              >
              <span class="dash-metric__note">
                {{
                  period === 'all'
                    ? `其中今日 ${validTodayOrders.length} 笔`
                    : `累计有效 ${validAllOrders.length} 笔订单`
                }}
              </span>
            </div>
          </article>

          <article class="dash-metric dash-metric--warm" data-testid="dash-metric-revenue">
            <span class="dash-metric__icon"><AppIcon name="Wallet" :size="21" /></span>
            <div class="dash-metric__body">
              <span class="dash-metric__label">{{
                period === 'all' ? '累计营业额' : '今日营业额'
              }}</span>
              <strong class="dash-metric__value">¥{{ scopedRevenue.toFixed(2) }}</strong>
              <span class="dash-metric__note">
                {{
                  period === 'today' && allRevenue !== scopedRevenue
                    ? `累计营业额 ¥${allRevenue.toFixed(2)}`
                    : '按有效订单金额统计'
                }}
              </span>
            </div>
          </article>

          <article class="dash-metric dash-metric--blue" data-testid="dash-metric-ticket">
            <span class="dash-metric__icon"><AppIcon name="ReceiptText" :size="21" /></span>
            <div class="dash-metric__body">
              <span class="dash-metric__label">{{
                period === 'all' ? '累计客单价' : '客单价'
              }}</span>
              <strong class="dash-metric__value">¥{{ scopedAvgTicket.toFixed(2) }}</strong>
              <span class="dash-metric__note">
                {{
                  period === 'today' && !scopedOrders.length && validAllOrders.length
                    ? `累计客单价 ¥${allAvgTicket.toFixed(2)}`
                    : '营业额 ÷ 有效订单数'
                }}
              </span>
            </div>
          </article>

          <article class="dash-metric dash-metric--leaf" data-testid="dash-metric-active">
            <span class="dash-metric__icon"><AppIcon name="Timer" :size="21" /></span>
            <div class="dash-metric__body">
              <span class="dash-metric__label">进行中订单</span>
              <strong class="dash-metric__value">{{ activeCount }}<small> 笔</small></strong>
              <span class="dash-metric__note">备餐中 / 待取餐</span>
            </div>
          </article>
        </section>

        <div class="dash-grid">
          <SectionPanel title="热销菜品 TOP5" :subtitle="hotSubtitle">
            <ol v-if="hotDishes.length" class="dash-hot">
              <li v-for="(item, index) in hotDishes" :key="item.name">
                <span class="dash-hot__rank">{{ index + 1 }}</span>
                <img class="dash-hot__img" :src="image(item.image)" :alt="item.name" />
                <div class="dash-hot__name">
                  <strong>{{ item.name }}</strong>
                  <span>
                    {{ item.fallback ? '历史' : period === 'all' ? '累计' : '今日' }}销量
                    {{ item.qty }} 份 · {{ item.fallback ? '参考销售额' : '销售额' }} ¥{{
                      item.amount.toFixed(2)
                    }}
                  </span>
                </div>
                <PriceTag :value="item.amount" size="sm" />
              </li>
            </ol>
            <EmptyState
              v-else
              title="今天还没有销量数据"
              detail="有新的有效订单后，这里会展示本档口最受欢迎的菜品。"
              icon="Flame"
              compact
            />
          </SectionPanel>

          <SectionPanel title="订单状态分布" subtitle="当前全部订单，不按日期筛选">
            <ul class="dash-status">
              <li v-for="item in statusStats" :key="item.key">
                <div class="dash-status__top">
                  <StatusTag :type="item.type" :text="item.label" size="sm" dot />
                  <strong>
                    {{ item.count }} 笔
                    <template v-if="item.key === 'refunded' && item.count > 0">
                      · ¥{{ refundedTotal.toFixed(2) }}
                    </template>
                    · {{ item.percent }}%
                  </strong>
                </div>
                <div
                  class="dash-status__track"
                  role="progressbar"
                  :aria-label="`${item.label}占比`"
                  :aria-valuenow="item.percent"
                  aria-valuemin="0"
                  aria-valuemax="100"
                >
                  <span
                    class="dash-status__fill"
                    :class="{ 'dash-status__fill--danger': item.key === 'refunded' }"
                    :style="{ width: `${item.percent}%` }"
                  ></span>
                </div>
              </li>
            </ul>
          </SectionPanel>
        </div>

        <SectionPanel
          title="售罄提醒"
          subtitle="本档口当前不可点的菜品"
          action-label="去处理"
          @action="$router.push('/admin/dishes')"
        >
          <div v-if="soldOutDishes.length" class="dash-sold">
            <div v-for="dish in soldOutDishes" :key="dish.id" class="dash-sold__item">
              <img :src="image(dish.image)" :alt="dish.name" />
              <div>
                <strong>{{ dish.name }}</strong>
                <span>{{ dish.category }} · {{ dish.desc || '暂无菜品说明' }}</span>
              </div>
              <StatusTag type="danger" text="已售罄" size="sm" dot />
            </div>
          </div>
          <EmptyState
            v-else
            title="本档口菜品状态良好"
            detail="当前没有售罄菜品，可以继续安心接单。"
            icon="CircleCheck"
            compact
          />
        </SectionPanel>
      </template>
    </div>
  </OrderShell>
</template>
