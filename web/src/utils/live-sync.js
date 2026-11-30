/**
 * 轻量跨端静默同步：页面处于前台且在线时，按固定间隔以及切回标签页/窗口时触发静默刷新，
 * 让双端（如手机下单 ↔ 电脑订单工作台、商家改价 ↔ 学生菜单）无需手动刷新即可同步最新数据。
 */
export function startLiveSync(refresh, { interval = 5000 } = {}) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {}
  let active = true
  let inFlight = false
  let lastRun = Date.now()

  const trigger = async () => {
    if (!active || inFlight) return
    if (document.visibilityState === 'hidden') return
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return
    inFlight = true
    try {
      await refresh()
      lastRun = Date.now()
    } catch {
      /* 后台静默同步失败时不打断当前页面交互 */
    } finally {
      inFlight = false
    }
  }

  const onVisible = () => {
    if (document.visibilityState === 'visible' && Date.now() - lastRun >= 1200) trigger()
  }
  const onFocus = () => {
    if (Date.now() - lastRun >= 1200) trigger()
  }
  const onOnline = () => {
    trigger()
  }

  const timer = window.setInterval(trigger, interval)
  document.addEventListener('visibilitychange', onVisible)
  window.addEventListener('focus', onFocus)
  window.addEventListener('online', onOnline)

  return () => {
    active = false
    window.clearInterval(timer)
    document.removeEventListener('visibilitychange', onVisible)
    window.removeEventListener('focus', onFocus)
    window.removeEventListener('online', onOnline)
  }
}
