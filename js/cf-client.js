/**
 * Zahra Leather Crafts — Cloudflare Worker + D1 + R2 Client
 * Drop-in replacement for the Supabase JS client methods used across storefront & admin.
 */
(function (global) {
  const DEFAULT_API_URL = 'https://zahra-api.zahraleathercrafts.workers.dev';
  const DEFAULT_R2_URL = 'https://pub-059977dcc8a34c23a0bf181f25c5cfa0.r2.dev';
  const TOKEN_KEY = 'zahra_cf_admin_token';
  const USER_KEY = 'zahra_cf_admin_user';

  function createZahraCloudflareClient(apiUrl, r2PublicUrl) {
    const baseUrl = String(apiUrl || DEFAULT_API_URL).replace(/\/+$/, '');
    const r2Url = String(r2PublicUrl || DEFAULT_R2_URL).replace(/\/+$/, '');

    function getToken() {
      try {
        return localStorage.getItem(TOKEN_KEY) || '';
      } catch {
        return '';
      }
    }

    function setSession(token, user) {
      try {
        if (token) {
          localStorage.setItem(TOKEN_KEY, token);
          localStorage.setItem(USER_KEY, JSON.stringify(user || {}));
        } else {
          localStorage.removeItem(TOKEN_KEY);
          localStorage.removeItem(USER_KEY);
        }
      } catch {}
    }

    async function apiFetch(path, options) {
      const opts = options ? { ...options } : {};
      const headers = new Headers(opts.headers || {});
      const token = getToken();
      if (token && !headers.has('Authorization')) {
        headers.set('Authorization', 'Bearer ' + token);
      }
      if (opts.body && !(opts.body instanceof FormData) && !headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      opts.headers = headers;

      try {
        const res = await fetch(baseUrl + path, opts);
        let data = null;
        const text = await res.text();
        if (text) {
          try {
            data = JSON.parse(text);
          } catch {
            data = { message: text };
          }
        }
        if (!res.ok) {
          const msg = (data && (data.error || data.message)) || ('HTTP ' + res.status);
          return { data: null, error: { message: msg, status: res.status } };
        }
        return { data, error: null };
      } catch (err) {
        return { data: null, error: { message: err && err.message ? err.message : 'Network error' } };
      }
    }

    const auth = {
      async getSession() {
        const token = getToken();
        if (!token) return { data: { session: null }, error: null };
        const res = await apiFetch('/api/auth/session', { method: 'GET' });
        if (res.error || !res.data || !res.data.user) {
          setSession('', null);
          return { data: { session: null }, error: null };
        }
        return {
          data: {
            session: {
              access_token: token,
              user: res.data.user,
            },
          },
          error: null,
        };
      },

      async signInWithPassword({ email, password }) {
        const res = await apiFetch('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        });
        if (res.error || !res.data || !res.data.token) {
          return { data: { session: null, user: null }, error: res.error || { message: 'Login failed' } };
        }
        setSession(res.data.token, res.data.user);
        return {
          data: {
            session: { access_token: res.data.token, user: res.data.user },
            user: res.data.user,
          },
          error: null,
        };
      },

      async signOut() {
        setSession('', null);
        return { error: null };
      },
    };

    const storage = {
      from(bucket) {
        return {
          async upload(filePath, file) {
            const cleanPath = String(filePath || '').replace(/^\/+/, '');
            const key = bucket ? (bucket + '/' + cleanPath) : cleanPath;
            const form = new FormData();
            form.append('file', file, cleanPath.split('/').pop() || 'upload.webp');
            form.append('key', key);
            form.append('folder', bucket || 'product-images');

            const isPublicFolder = !getToken() && (bucket === 'review-images' || bucket === 'custom-order-images');
            const endpoint = isPublicFolder ? '/api/upload/public' : '/api/upload';
            const res = await apiFetch(endpoint, { method: 'POST', body: form });
            if (res.error) return { data: null, error: res.error };
            return { data: { path: cleanPath, fullPath: res.data.key, publicUrl: res.data.url }, error: null };
          },

          getPublicUrl(filePath) {
            const cleanPath = String(filePath || '').replace(/^\/+/, '');
            const key = bucket ? (bucket + '/' + cleanPath) : cleanPath;
            return { data: { publicUrl: r2Url + '/' + key } };
          },
        };
      },
    };

    function createQueryBuilder(table) {
      const state = {
        op: 'select',
        payload: null,
        filters: [],
        orders: [],
        limitCount: null,
        single: false,
      };

      const adminTableMap = {
        products: '/api/admin/products',
        categories: '/api/admin/categories',
        website_content: '/api/admin/website-content',
        orders: '/api/admin/orders',
        discount_codes: '/api/admin/discounts',
        reviews: '/api/admin/reviews',
      };

      async function exec() {
        const hasAdminToken = Boolean(getToken());

        if (state.op === 'select') {
          let path = '';
          if (table === 'products') path = hasAdminToken ? '/api/products?all=1' : '/api/products';
          else if (table === 'categories') path = '/api/categories';
          else if (table === 'website_content') path = '/api/website-content';
          else if (table === 'reviews') path = hasAdminToken ? '/api/reviews?all=1' : '/api/reviews';
          else if (table === 'orders') path = '/api/admin/orders';
          else if (table === 'discount_codes') path = '/api/admin/discounts';
          else return { data: null, error: { message: 'Unknown table: ' + table } };

          const res = await apiFetch(path, { method: 'GET' });
          if (res.error) return res;
          let rows = Array.isArray(res.data) ? res.data.slice() : [];

          state.filters.forEach(f => {
            if (f.type === 'eq') {
              rows = rows.filter(r => String(r[f.col]) === String(f.val));
            } else if (f.type === 'ilike') {
              const target = String(f.val || '').toLowerCase();
              rows = rows.filter(r => String(r[f.col] || '').toLowerCase() === target);
            }
          });

          if (state.orders.length) {
            rows.sort((a, b) => {
              for (const ord of state.orders) {
                const av = a[ord.col];
                const bv = b[ord.col];
                if (av === bv) continue;
                if (av === null || av === undefined) return 1;
                if (bv === null || bv === undefined) return -1;
                const cmp = av < bv ? -1 : 1;
                return ord.ascending ? cmp : -cmp;
              }
              return 0;
            });
          }

          if (state.limitCount !== null && state.limitCount >= 0) {
            rows = rows.slice(0, state.limitCount);
          }

          if (state.single) {
            return { data: rows[0] || null, count: rows.length, error: null };
          }
          return { data: state.head ? null : rows, count: rows.length, error: null };
        }

        if (state.op === 'insert') {
          const items = Array.isArray(state.payload) ? state.payload : [state.payload];
          if (table === 'reviews' && !hasAdminToken) {
            const res = await apiFetch('/api/reviews', { method: 'POST', body: JSON.stringify(items[0]) });
            return res;
          }
          const base = adminTableMap[table];
          if (!base) return { data: null, error: { message: 'Insert not supported for ' + table } };
          let last = null;
          for (const item of items) {
            const res = await apiFetch(base, { method: 'POST', body: JSON.stringify(item) });
            if (res.error) return res;
            last = res.data;
          }
          return { data: last, error: null };
        }

        if (state.op === 'upsert') {
          const items = Array.isArray(state.payload) ? state.payload : [state.payload];
          if (table === 'website_content') {
            let last = null;
            for (const item of items) {
              const res = await apiFetch('/api/admin/website-content/' + encodeURIComponent(item.id), {
                method: 'PUT',
                body: JSON.stringify(item),
              });
              if (res.error) return res;
              last = res.data;
            }
            return { data: last, error: null };
          }
          if (table === 'categories') {
            let last = null;
            for (const item of items) {
              const res = await apiFetch('/api/admin/categories', {
                method: 'POST',
                body: JSON.stringify(item),
              });
              if (res.error) return res;
              last = res.data;
            }
            return { data: last, error: null };
          }
          return { data: null, error: { message: 'Upsert not supported for ' + table } };
        }

        if (state.op === 'update') {
          const eqFilter = state.filters.find(f => f.type === 'eq');
          const id = eqFilter ? eqFilter.val : null;
          const base = adminTableMap[table];
          if (!base || id === null || id === undefined) {
            return { data: null, error: { message: 'Missing id for update on ' + table } };
          }
          return apiFetch(base + '/' + encodeURIComponent(String(id)), {
            method: 'PUT',
            body: JSON.stringify(state.payload),
          });
        }

        if (state.op === 'delete') {
          const eqFilter = state.filters.find(f => f.type === 'eq');
          const id = eqFilter ? eqFilter.val : null;
          const base = adminTableMap[table];
          if (!base || id === null || id === undefined) {
            return { data: null, error: { message: 'Missing id for delete on ' + table } };
          }
          return apiFetch(base + '/' + encodeURIComponent(String(id)), {
            method: 'DELETE',
          });
        }

        return { data: null, error: { message: 'Unsupported operation' } };
      }

      const builder = {
        select(_cols, opts) {
          if (opts && opts.head) state.head = true;
          return builder;
        },
        insert(payload) { state.op = 'insert'; state.payload = payload; return builder; },
        upsert(payload) { state.op = 'upsert'; state.payload = payload; return builder; },
        update(payload) { state.op = 'update'; state.payload = payload; return builder; },
        delete() { state.op = 'delete'; return builder; },
        eq(col, val) { state.filters.push({ type: 'eq', col, val }); return builder; },
        ilike(col, val) { state.filters.push({ type: 'ilike', col, val }); return builder; },
        order(col, opts) {
          state.orders.push({ col, ascending: !opts || opts.ascending !== false });
          return builder;
        },
        limit(n) {
          const num = parseInt(n, 10);
          if (!Number.isNaN(num) && num >= 0) state.limitCount = num;
          return builder;
        },
        maybeSingle() { state.single = true; return builder; },
        single() { state.single = true; return builder; },
        then(resolve, reject) { return exec().then(resolve, reject); },
      };
      return builder;
    }

    async function rpc(fnName, params) {
      if (fnName === 'validate_discount_code') {
        return apiFetch('/api/discount/validate', {
          method: 'POST',
          body: JSON.stringify({
            code: params && params.p_code,
            subtotal: params && params.p_subtotal,
          }),
        });
      }
      if (fnName === 'create_customer_order') {
        return apiFetch('/api/orders', {
          method: 'POST',
          body: JSON.stringify((params && params.p_order) || {}),
        });
      }
      if (fnName === 'create_custom_order') {
        return apiFetch('/api/custom-orders', {
          method: 'POST',
          body: JSON.stringify((params && params.p_order) || {}),
        });
      }
      return { data: null, error: { message: 'Unknown RPC: ' + fnName } };
    }

    return {
      auth,
      storage,
      from: createQueryBuilder,
      rpc,
      _isCloudflareClient: true,
    };
  }

  global.ZAHRA_CF_API_URL = DEFAULT_API_URL;
  global.ZAHRA_CF_R2_URL = DEFAULT_R2_URL;
  global.createZahraCloudflareClient = createZahraCloudflareClient;
})(typeof window !== 'undefined' ? window : globalThis);
