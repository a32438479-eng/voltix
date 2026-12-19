(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const state = {
    users: [],
    config: { bannerText: '', offers: [], extras: [] },
    editingId: null
  };

  async function api(url, options) {
    const opts = options || {};
    const init = { method: opts.method || 'GET', credentials: 'same-origin', headers: {} };
    if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    const res = await fetch('/admin' + url, init);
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
    return (Number(value) || 0).toLocaleString('en-US') + ' دج';
  }

  function showScreen(id) {
    document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
  }

  function showToast(message) {
    const t = $('toast');
    t.textContent = message;
    t.classList.remove('hidden');
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => t.classList.add('hidden'), 2600);
  }

  function showLogin(message) {
    showScreen('admin-login');
    $('admin-login-error').textContent = message || '';
  }

  function handleError(err) {
    if (err.status === 401) {
      closeModal();
      showLogin('انتهت الجلسة، سجل الدخول من جديد');
      return;
    }
    showToast(err.message);
  }

  function showAdminTab(name) {
    document.querySelectorAll('[data-admin-tab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.adminTab === name);
    });
    document.querySelectorAll('.admin-tab').forEach((s) => {
      s.classList.toggle('active', s.id === 'admin-' + name);
    });
  }

  async function enterPanel() {
    showScreen('admin-panel');
    showAdminTab('users');
    await Promise.all([loadUsers(), loadConfig({ resetBanner: true })]);
  }

  // ================= المستخدمون =================

  async function loadUsers() {
    try {
      const data = await api('/api/users');
      state.users = data.users || [];
      renderStats();
      renderUsers();
    } catch (err) {
      handleError(err);
    }
  }

  function renderStats() {
    const total = state.users.length;
    const blocked = state.users.filter((u) => u.blocked).length;
    const sum = state.users.reduce((acc, u) => acc + (Number(u.balance) || 0), 0);
    $('stat-total').textContent = String(total);
    $('stat-blocked').textContent = String(blocked);
    $('stat-balance').textContent = formatDj(sum);
  }

  function renderUsers() {
    const q = $('user-search').value.trim().toLowerCase();
    const list = $('users-list');
    list.textContent = '';

    const filtered = state.users.filter((u) => {
      if (!q) return true;
      return u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q);
    });

    if (filtered.length === 0) {
      const p = document.createElement('p');
      p.className = 'empty';
      p.textContent = 'لا يوجد مستخدمون مطابقون';
      list.appendChild(p);
      return;
    }

    filtered.forEach((user) => {
      const card = document.createElement('article');
      card.className = 'glass user-card';

      const info = document.createElement('div');
      info.className = 'user-info';

      const name = document.createElement('strong');
      name.textContent = user.name;

      const email = document.createElement('span');
      email.className = 'muted';
      email.textContent = user.email;

      const meta = document.createElement('span');
      meta.className = 'meta';
      meta.textContent = (user.role === 'admin' ? 'مدير' : 'مستخدم') + ' • ' + formatDj(user.balance) + ' • XP ' + user.xp;

      info.append(name, email, meta);

      if (user.blocked) {
        const badge = document.createElement('span');
        badge.className = 'badge danger';
        badge.textContent = 'محظور';
        info.appendChild(badge);
      }

      const actions = document.createElement('div');
      actions.className = 'user-actions';

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn ghost small';
      editBtn.textContent = 'تعديل';
      editBtn.addEventListener('click', () => openUserModal(user.id));

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn danger small';
      delBtn.textContent = 'حذف';
      delBtn.addEventListener('click', () => deleteUser(user));

      actions.append(editBtn, delBtn);
      card.append(info, actions);
      list.appendChild(card);
    });
  }

  function openUserModal(id) {
    const user = state.users.find((u) => u.id === id);
    if (!user) return;
    state.editingId = id;
    $('edit-name').value = user.name;
    $('edit-email').value = user.email;
    $('edit-balance').value = user.balance;
    $('edit-xp').value = user.xp;
    $('edit-role').value = user.role;
    $('edit-blocked').checked = !!user.blocked;
    $('new-password').value = '';
    $('modal-message').textContent = '';
    $('user-modal').classList.remove('hidden');
  }

  function closeModal() {
    state.editingId = null;
    $('user-modal').classList.add('hidden');
    $('new-password').value = '';
    $('modal-message').textContent = '';
  }

  async function deleteUser(user) {
    if (!window.confirm('حذف المستخدم ' + user.name + ' نهائياً؟')) return;
    try {
      await api('/api/users/' + encodeURIComponent(user.id), { method: 'DELETE' });
      showToast('تم حذف المستخدم');
      await loadUsers();
    } catch (err) {
      handleError(err);
    }
  }

  $('user-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.editingId) return;
    const body = {
      name: $('edit-name').value,
      email: $('edit-email').value,
      balance: Number($('edit-balance').value),
      xp: Number($('edit-xp').value),
      role: $('edit-role').value,
      blocked: $('edit-blocked').checked
    };
    try {
      await api('/api/users/' + encodeURIComponent(state.editingId), { method: 'PATCH', body: body });
      showToast('تم حفظ التعديلات');
      closeModal();
      await loadUsers();
    } catch (err) {
      if (err.status === 401) {
        handleError(err);
      } else {
        $('modal-message').textContent = err.message;
      }
    }
  });

  $('password-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.editingId) return;
    const password = $('new-password').value;
    try {
      await api('/api/users/' + encodeURIComponent(state.editingId) + '/password', {
        method: 'POST',
        body: { password: password }
      });
      $('new-password').value = '';
      $('modal-message').textContent = 'تم تعيين كلمة المرور الجديدة وإنهاء جلسات المستخدم';
      await loadUsers();
    } catch (err) {
      if (err.status === 401) {
        handleError(err);
      } else {
        $('modal-message').textContent = err.message;
      }
    }
  });

  $('close-modal').addEventListener('click', closeModal);
  $('user-search').addEventListener('input', renderUsers);
  $('refresh-users').addEventListener('click', loadUsers);

  // ================= إضافات عن بُعد =================

  async function loadConfig(options) {
    const opts = options || {};
    try {
      const data = await api('/api/site-config');
      state.config = data;
      renderRemote(opts.resetBanner);
    } catch (err) {
      handleError(err);
    }
  }

  function renderRemote(resetBanner) {
    if (resetBanner) {
      $('banner-text').value = state.config.bannerText || '';
      updateBannerCount();
    }
    renderItems('offers-list', state.config.offers || [], 'offers');
    renderItems('extras-list', state.config.extras || [], 'extras');
  }

  function updateBannerCount() {
    $('banner-count').textContent = $('banner-text').value.length + '/200';
  }

  function renderItems(containerId, items, kind) {
    const list = $(containerId);
    list.textContent = '';

    if (items.length === 0) {
      const p = document.createElement('p');
      p.className = 'empty';
      p.textContent = 'لا توجد عناصر بعد';
      list.appendChild(p);
      return;
    }

    items.forEach((item) => {
      const card = document.createElement('article');
      card.className = 'glass item-card';

      const info = document.createElement('div');
      info.style.flex = '1';
      info.style.minWidth = '0';

      const h = document.createElement('h4');
      h.textContent = item.title;

      const p = document.createElement('p');
      p.textContent = item.content;

      info.append(h, p);

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn danger small';
      del.textContent = 'حذف';
      del.addEventListener('click', () => deleteItem(kind, item));

      card.append(info, del);
      list.appendChild(card);
    });
  }

  async function deleteItem(kind, item) {
    if (!window.confirm('حذف هذا العنصر؟')) return;
    try {
      await api('/api/' + kind + '/' + encodeURIComponent(item.id), { method: 'DELETE' });
      showToast('تم الحذف');
      await loadConfig({ resetBanner: false });
    } catch (err) {
      handleError(err);
    }
  }

  $('banner-text').addEventListener('input', updateBannerCount);

  $('banner-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/site-config/banner', {
        method: 'PATCH',
        body: { bannerText: $('banner-text').value }
      });
      showToast('تم تحديث البانر في موقع المستخدمين');
      await loadConfig({ resetBanner: false });
    } catch (err) {
      handleError(err);
    }
  });

  async function submitItem(form, endpoint) {
    try {
      await api(endpoint, {
        method: 'POST',
        body: {
          title: form.elements.title.value,
          content: form.elements.content.value
        }
      });
      form.reset();
      showToast('تمت الإضافة');
      await loadConfig({ resetBanner: false });
    } catch (err) {
      handleError(err);
    }
  }

  $('offer-form').addEventListener('submit', (e) => {
    e.preventDefault();
    submitItem(e.currentTarget, '/api/offers');
  });

  $('extra-form').addEventListener('submit', (e) => {
    e.preventDefault();
    submitItem(e.currentTarget, '/api/extras');
  });

  // ================= التنقل والدخول والخروج =================

  document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
    btn.addEventListener('click', () => showAdminTab(btn.dataset.adminTab));
  });

  $('admin-login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    $('admin-login-error').textContent = '';
    try {
      await api('/api/admin-login', {
        method: 'POST',
        body: {
          email: form.elements.email.value,
          password: form.elements.password.value
        }
      });
      form.reset();
      await enterPanel();
    } catch (err) {
      $('admin-login-error').textContent = err.message;
    } finally {
      submitBtn.disabled = false;
    }
  });

  $('admin-logout').addEventListener('click', async () => {
    try {
      await api('/api/admin-logout', { method: 'POST' });
    } catch (_) {
      // نكمل الخروج محلياً
    }
    closeModal();
    state.users = [];
    showLogin('تم تسجيل الخروج');
  });

  (async function boot() {
    try {
      await api('/api/me');
      await enterPanel();
    } catch (err) {
      showLogin(err.status === 401 ? '' : err.message);
    }
  })();
})();
