import http from './http'

/** 订单接口：列表 / 详情 / 下单 / 状态流转，全部带 catch 由调用方兜底 */
export const ordersApi = {
  list: () => http.get('/orders').then((res) => res.data),
  detail: (id) => http.get(`/orders/${id}`).then((res) => res.data),
  create: (payload, key) =>
    http.post('/orders', payload, { headers: { 'Idempotency-Key': key } }).then((res) => res.data),
  rate: (id, dishId, stars) =>
    http
      .put(`/orders/${encodeURIComponent(id)}/ratings/${encodeURIComponent(dishId)}`, { stars })
      .then((res) => res.data),
  update: (id, payload) => http.put(`/orders/${id}`, payload).then((res) => res.data),
  confirm: (id, stallId) =>
    http
      .put(`/orders/${id}`, stallId ? { action: 'confirm', stallId } : { action: 'confirm' })
      .then((res) => res.data),
  advance: (id) => http.put(`/orders/${id}`, { action: 'next' }).then((res) => res.data),
  pay: (id, paymentMethod = 'campus_card') =>
    http.put(`/orders/${id}`, { action: 'pay', paymentMethod }).then((res) => res.data),
  cancel: (id, reason = '') =>
    http.put(`/orders/${id}`, { action: 'cancel', reason }).then((res) => res.data),
  delay: (id, { minutes, reason = '' }) =>
    http.put(`/orders/${id}`, { action: 'delay', minutes, reason }).then((res) => res.data),
  requestRefund: (id, { stallId = '', reason = '' } = {}) =>
    http
      .put(
        `/orders/${id}`,
        stallId
          ? { action: 'refund_request', stallId, reason }
          : { action: 'refund_request', reason },
      )
      .then((res) => res.data),
  cancelRefund: (id, stallId = '') =>
    http
      .put(
        `/orders/${id}`,
        stallId ? { action: 'refund_cancel', stallId } : { action: 'refund_cancel' },
      )
      .then((res) => res.data),
  approveRefund: (id, { reason = '' } = {}) =>
    http.put(`/orders/${id}`, { action: 'refund_approve', reason }).then((res) => res.data),
  rejectRefund: (id, { reason = '' } = {}) =>
    http.put(`/orders/${id}`, { action: 'refund_reject', reason }).then((res) => res.data),
  directRefund: (id, { reason = '' } = {}) =>
    http.put(`/orders/${id}`, { action: 'refund', reason }).then((res) => res.data),
}
