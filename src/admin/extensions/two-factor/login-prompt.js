/**
 * Asks for the two-factor code on the admin login and password-reset pages.
 *
 * Strapi's login form only sends email and password. When the server answers
 * "TwoFactorRequired" (src/middlewares/two-factor.ts), this shows a small code
 * box, sends the same request again with `twoFactorCode`, and hands the final
 * answer back to Strapi's form, which then signs in as usual (or shows the
 * error if the box is cancelled).
 */

const GATED_PATH = /\/admin\/(login|reset-password)$/;
const CODE_ERRORS = new Set(['TwoFactorRequired', 'TwoFactorInvalid']);

async function readError(res) {
  if (res.status !== 400) return null;
  try {
    const body = await res.clone().json();
    return body?.error || null;
  } catch {
    return null;
  }
}

function askForCode(errorText) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'tf-title');
    overlay.style.cssText =
      'position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;' +
      'background:rgba(20,20,30,.55);font-family:inherit;padding:16px;';

    overlay.innerHTML = `
      <form style="background:#fff;color:#32324d;border-radius:8px;box-shadow:0 10px 40px rgba(0,0,0,.25);width:100%;max-width:380px;padding:28px 28px 24px;">
        <h2 id="tf-title" style="margin:0 0 8px;font-size:18px;font-weight:600;">Two-factor code</h2>
        <p style="margin:0 0 18px;font-size:14px;line-height:1.5;color:#666687;">
          Open your authenticator app and enter the 6-digit code for <b>Shottyodhara Protidin</b>.
        </p>
        <input name="code" autocomplete="one-time-code" inputmode="numeric" maxlength="11" spellcheck="false"
          aria-label="Two-factor code"
          style="width:100%;box-sizing:border-box;font-size:24px;letter-spacing:6px;text-align:center;padding:10px 12px;border:1px solid #dcdce4;border-radius:4px;outline-color:#eb0254;" />
        <p data-error style="min-height:20px;margin:8px 0 0;font-size:13px;color:#d02b20;"></p>
        <p style="margin:4px 0 18px;font-size:12.5px;line-height:1.5;color:#8e8ea9;">
          Lost your phone? Enter one of your backup codes instead.
        </p>
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          <button type="button" data-cancel style="padding:9px 16px;border:1px solid #dcdce4;background:#fff;color:#32324d;border-radius:4px;font-size:14px;cursor:pointer;">Cancel</button>
          <button type="submit" style="padding:9px 18px;border:0;background:#eb0254;color:#fff;border-radius:4px;font-size:14px;font-weight:600;cursor:pointer;">Verify</button>
        </div>
      </form>`;

    const form = overlay.querySelector('form');
    const input = overlay.querySelector('input');
    const error = overlay.querySelector('[data-error]');
    error.textContent = errorText || '';

    const done = (value) => {
      overlay.remove();
      resolve(value);
    };
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const value = input.value.trim().replace(/\s/g, '');
      if (!value) {
        error.textContent = 'Enter the code.';
        return;
      }
      done(value);
    });
    overlay.querySelector('[data-cancel]').addEventListener('click', () => done(null));
    overlay.addEventListener('keydown', (e) => e.key === 'Escape' && done(null));

    document.body.appendChild(overlay);
    input.focus();
  });
}

export function installTwoFactorLoginPrompt() {
  if (typeof window === 'undefined' || window.__twoFactorPrompt) return;
  window.__twoFactorPrompt = true;
  const realFetch = window.fetch.bind(window);

  window.fetch = async (input, init = {}) => {
    const request = typeof Request !== 'undefined' && input instanceof Request ? input : null;
    let url;
    try {
      url = new URL(request ? request.url : String(input), window.location.href);
    } catch {
      return realFetch(input, init);
    }
    const method = String(init.method || request?.method || 'GET').toUpperCase();
    if (method !== 'POST' || !GATED_PATH.test(url.pathname)) return realFetch(input, init);

    const bodyText = typeof init.body === 'string' ? init.body : request ? await request.clone().text() : null;
    let res = await realFetch(input, init);
    if (bodyText === null) return res;

    for (let attempt = 0; attempt < 10; attempt += 1) {
      const err = await readError(res);
      if (!err || !CODE_ERRORS.has(err.name)) return res;
      const code = await askForCode(err.name === 'TwoFactorInvalid' ? err.message : '');
      if (!code) return res;

      let payload;
      try {
        payload = JSON.parse(bodyText);
      } catch {
        return res;
      }
      const headers = new Headers(init.headers || request?.headers || {});
      headers.set('Content-Type', 'application/json');
      res = await realFetch(url.toString(), {
        method: 'POST',
        headers,
        credentials: init.credentials || request?.credentials || 'same-origin',
        body: JSON.stringify({ ...payload, twoFactorCode: code }),
      });
    }
    return res;
  };
}
