(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const state = { user: null, config: null };

  async function api(url, options) {
    const opts = options || {};
    const init = { method: opts.method || 'GET', credentials: 'same-origin', headers: {} };
    if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    const res = await fetch(url, init);
    let data = null;
    try {
      data = await res.json();
    } catch (_) {
      data = null;
    }
    if (!res.ok) {
      const err = new Error((data && data.error) || 'حدث خطأ غير متوقع');
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function formatDj(value) {
    const n = Number(value) || 0;
    return n.toLocaleString('en-US') + ' دج';
  }

  function showScreen(id) {
    document.querySelectorAll('.screen').forEach((s) => {
      s.classList.toggle('active', s.id === id);
    });
  }

  function showToast(message) {
    const t = $('toast');
    t.textContent = message;
    t.classList.remove('hidden');
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => t.classList.add('hidden'), 2600);
  }

  function setAuthError(message) {
    $('auth-error').textContent = message || '';
  }

  function switchAuthTab(name) {
    document.querySelectorAll('[data-auth-tab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.authTab === name);
    });
    $('login-form').classList.toggle('hidden', name !== 'login');
    $('register-form').classList.toggle('hidden', name !== 'register');
    setAuthError('');
  }

  function showTab(name) {
    document.querySelectorAll('.tab-panel').forEach((p) => {
      p.classList.toggle('active', p.id === 'tab-' + name);
    });
    document.querySelectorAll('.nav-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === name);
    });
  }

  function renderUser() {
    const u = state.user;
    if (!u) return;
    $('header-name').textContent = u.name;
    $('home-balance').textContent = formatDj(u.balance);
    $('wallet-balance').textContent = formatDj(u.balance);
    $('wallet-xp').textContent = String(u.xp || 0);
    $('profile-name').textContent = u.name;
    $('profile-email').textContent = u.email;
  }

  function renderList(containerId, items, emptyText) {
    const container = $(containerId);
    container.textContent = '';
    if (!Array.isArray(items) || items.length === 0) {
      const p = document.createElement('p');
      p.className = 'empty';
      p.textContent = emptyText;
      container.appendChild(p);
      return;
    }
    items.forEach((item) => {
      const card = document.createElement('article');
      card.className = 'glass item-card';
      const h = document.createElement('h4');
      h.textContent = item.title || '';
      const p = document.createElement('p');
      p.textContent = item.content || '';
      card.append(h, p);
      container.appendChild(card);
    });
  }

  function renderConfig() {
    const cfg = state.config || { bannerText: '', offers: [], extras: [] };
    const banner = $('remote-banner');
    const text = typeof cfg.bannerText === 'string' ? cfg.bannerText.trim() : '';
    if (text) {
      banner.textContent = text;
      banner.classList.remove('hidden');
    } else {
      banner.textContent = '';
      banner.classList.add('hidden');
    }
    renderList('remote-offers', cfg.offers, 'لا توجد عروض حالياً');
    renderList('remote-extras', cfg.extras, 'لا توجد تحديثات حالياً');
  }

  function renderAll() {
    renderUser();
    renderConfig();
  }

  async function loadConfig() {
    try {
      state.config = await api('/api/site-config');
    } catch (err) {
      state.config = null;
      showToast('تعذر تحميل بيانات الموقع');
    }
    renderConfig();
  }

  function enterApp() {
    showScreen('app');
    showTab('home');
    renderAll();
  }

  function backToAuth(message) {
    state.user = null;
    showScreen('auth');
    switchAuthTab('login');
    setAuthError(message || '');
  }

  async function boot() {
    const started = Date.now();
    let user = null;
    try {
      const data = await api('/api/me');
      user = data.user;
    } catch (_) {
      user = null;
    }
    const wait = Math.max(0, 1200 - (Date.now() - started));
    await new Promise((resolve) => setTimeout(resolve, wait));

    if (user) {
      state.user = user;
      await loadConfig();
      enterApp();
    } else {
      showScreen('auth');
    }
  }

  // ----- تبويبات تسجيل الدخول -----
  document.querySelectorAll('[data-auth-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchAuthTab(btn.dataset.authTab));
  });

  // ----- تسجيل الدخول -----
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    setAuthError('');
    const form = e.currentTarget;
    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    try {
      const data = await api('/api/login', {
        method: 'POST',
        body: {
          email: form.elements.email.value,
          password: form.elements.password.value
        }
      });
      state.user = data.user;
      form.reset();
      await loadConfig();
      enterApp();
    } catch (err) {
      setAuthError(err.message);
    } finally {
      submitBtn.disabled = false;
    }
  });

  // ----- إنشاء الحساب -----
  $('register-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    setAuthError('');
    const form = e.currentTarget;
    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    try {
      const data = await api('/api/register', {
        method: 'POST',
        body: {
          name: form.elements.name.value,
          email: form.elements.email.value,
          password: form.elements.password.value
        }
      });
      state.user = data.user;
      form.reset();
      await loadConfig();
      enterApp();
    } catch (err) {
      setAuthError(err.message);
    } finally {
      submitBtn.disabled = false;
    }
  });

  // ----- التنقل السفلي -----
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => showTab(btn.dataset.tab));
  });

  // ----- تحديث الرئيسية -----
  $('refresh-home').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const me = await api('/api/me');
      state.user = me.user;
      await loadConfig();
      renderAll();
      showToast('تم التحديث');
    } catch (err) {
      if (err.status === 401) {
        backToAuth('انتهت الجلسة، سجل الدخول من جديد');
      } else {
        showToast(err.message);
      }
    } finally {
      btn.disabled = false;
    }
  });

  // ----- Free Fire -----
  $('ff-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const uid = $('ff-uid').value.trim();
    const msg = $('ff-message');
    if (!/^\d{6,12}$/.test(uid)) {
      msg.className = 'error-text';
      msg.textContent = 'UID يجب أن يتكون من 6 إلى 12 رقماً';
      return;
    }
    msg.className = 'info-text';
    msg.textContent = 'تم استلام UID ' + uid + '. التحقق من الحساب غير مفعل بعد.';
  });

  // ----- تسجيل الخروج -----
  $('logout-btn').addEventListener('click', async () => {
    try {
      await api('/api/logout', { method: 'POST' });
    } catch (_) {
      // نكمل تسجيل الخروج محلياً حتى لو فشل الطلب
    }
    $('ff-message').textContent = '';
    backToAuth('');
    showToast('تم تسجيل الخروج');
  });

  boot();
})();
