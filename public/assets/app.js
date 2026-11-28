/* 青屿收银台 · 前端交互（无第三方依赖） */
(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  // 移动端后台侧栏
  const sidebar = $('[data-sidebar]');
  const backdrop = $('[data-sidebar-backdrop]');
  const toggle = $('[data-sidebar-toggle]');
  const closeSidebar = () => {
    sidebar?.classList.remove('open');
    backdrop?.classList.remove('open');
  };
  toggle?.addEventListener('click', () => {
    sidebar?.classList.toggle('open');
    backdrop?.classList.toggle('open');
  });
  backdrop?.addEventListener('click', closeSidebar);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeSidebar();
  });

  // 需要二次确认的操作
  $$('form[data-confirm]').forEach((form) => {
    form.addEventListener('submit', (event) => {
      if (form.dataset.confirmed === '1') return;
      const message = form.getAttribute('data-confirm') || '确定执行此操作？';
      if (!window.confirm(message)) {
        event.preventDefault();
        return;
      }
      form.dataset.confirmed = '1';
    });
  });

  // 收银台金额快捷选项
  const amountInput = $('input[name="amount"]');
  $$('[data-amount-preset]').forEach((button) => {
    button.addEventListener('click', () => {
      if (!amountInput) return;
      amountInput.value = button.getAttribute('data-amount-preset') || '';
      amountInput.focus();
      $$('[data-amount-preset]').forEach((b) => b.classList.remove('active'));
      button.classList.add('active');
    });
  });

  // 提交按钮防重复点击
  $$('form[data-checkout-form]').forEach((form) => {
    form.addEventListener('submit', () => {
      const button = form.querySelector('button[type="submit"]');
      if (!button) return;
      window.setTimeout(() => {
        button.disabled = true;
        button.dataset.originalText = button.textContent;
        button.textContent = '正在创建订单…';
      }, 0);
    });
  });

  // 订单状态自动轮询
  const statusRoot = $('[data-status-root]');
  if (statusRoot) {
    const terminal = new Set(['paid', 'failed', 'expired', 'closed']);
    const orderNo = statusRoot.dataset.orderNo;
    const token = statusRoot.dataset.token;
    const pollUrl = statusRoot.dataset.pollUrl;
    let lastStatus = statusRoot.dataset.initialStatus || 'pending';
    let lastNotifyStatus = statusRoot.dataset.initialNotify || '';
    let timer = null;
    let stopped = false;

    const labels = {
      pending: { title: '等待支付', subtitle: '订单已创建，正在等待支付宝返回支付结果。' },
      paid: { title: '支付成功', subtitle: '支付宝已确认收款，系统正在通知商户服务。' },
      failed: { title: '支付未完成', subtitle: '支付宝交易已关闭，请重新下单或更换支付方式。' },
      expired: { title: '订单已超时', subtitle: '该订单已超过支付时限，请重新下单。' },
      closed: { title: '订单已关闭', subtitle: '该订单已关闭，无法继续支付。' },
    };

    function classFor(status) {
      return ['status-pill', `status-${status}`].join(' ');
    }

    function update(data) {
      const order = data.order;
      const next = order.status;
      const pill = $('[data-status-pill]');
      const orb = $('[data-status-orb]');
      const title = $('[data-status-title]');
      const subtitle = $('[data-status-subtitle]');
      const count = $('[data-query-count]');
      const notify = $('[data-notify-status]');
      const notifyCopy = $('[data-notify-copy]');

      if (pill) {
        pill.className = classFor(next);
        pill.textContent = { pending: '待支付', paid: '已支付', failed: '支付失败', expired: '已超时', closed: '已关闭' }[next] || next;
      }
      if (orb) orb.className = `status-orb ${next}`;
      if (title && labels[next]) title.textContent = labels[next].title;
      if (subtitle && labels[next]) subtitle.textContent = labels[next].subtitle;
      if (count) count.textContent = String(order.query_attempts);
      const notifyMap = { pending: '待投递', delivering: '投递中', success: '已送达', failed: '投递失败', skipped: '未配置' };
      const notifyCopyMap = {
        pending: '支付结果已生成，正在等待投递。',
        delivering: '正在向商户服务投递结果。',
        success: '商户服务已确认收到结果。',
        failed: '最近一次投递失败，系统会按退避策略自动重试。',
        skipped: '未配置商户回调地址，结果已保存在系统后台。',
      };
      if (notify && data.notification) {
        notify.textContent = notifyMap[data.notification.status] || data.notification.status;
        lastNotifyStatus = data.notification.status;
      } else if (notify) {
        notify.textContent = next === 'paid' ? '回调生成中' : '等待支付结果';
        lastNotifyStatus = '';
      }
      if (notifyCopy) {
        notifyCopy.textContent = notifyCopyMap[lastNotifyStatus]
          || (next === 'paid' ? '回调记录生成中。' : '支付成功后将自动发送给商户服务。');
      }

      if (next !== lastStatus) {
        window.location.reload();
        return;
      }
      const notifyFinal = ['success', 'failed', 'skipped'].includes(lastNotifyStatus);
      if (terminal.has(next) && notifyFinal) {
        stopped = true;
        if (timer) window.clearTimeout(timer);
      }
      lastStatus = next;
    }

    async function poll() {
      if (stopped || document.hidden) {
        schedule();
        return;
      }
      try {
        const response = await fetch(`${pollUrl}?token=${encodeURIComponent(token)}`, {
          headers: { accept: 'application/json' },
          cache: 'no-store',
        });
        if (response.ok) {
          const data = await response.json();
          if (data.ok) update(data);
        }
      } catch (error) {
        const note = $('[data-refresh-note]');
        if (note) note.textContent = '网络波动，正在自动重试…';
      }
      schedule();
    }

    function schedule() {
      if (stopped) return;
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(poll, 2500);
    }

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && !stopped) poll();
    });
    const shouldPoll = !terminal.has(lastStatus)
      || !['success', 'failed', 'skipped'].includes(lastNotifyStatus);
    if (shouldPoll) schedule();
  }

  // 复制订单号/事件 ID
  $$('[data-copy]').forEach((button) => {
    button.addEventListener('click', async () => {
      const value = button.getAttribute('data-copy');
      if (!value) return;
      try {
        await navigator.clipboard.writeText(value);
        const original = button.textContent;
        button.textContent = '已复制';
        window.setTimeout(() => { button.textContent = original; }, 1400);
      } catch {
        button.textContent = '复制失败';
      }
    });
  });
})();
