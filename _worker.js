// Stops visitor text being read as HTML in the admin email.
const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/\n/g, '<br>');

// Used on both emails.
const signature = '<p>Warm regards,<br>DMG</p><p><a href="https://dmg.com.au">dmg.com.au</a></p>';

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname !== '/api/contact') return env.ASSETS.fetch(request);
    if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });

    let data;
    try { data = await request.json(); } catch { return new Response('Bad request', { status: 400 }); }

    const clean = (v, max) => String(v ?? '').trim().slice(0, max);
    const name = clean(data?.name, 80).replace(/[\r\n]+/g, ' ');
    const email = clean(data?.email, 254);
    const message = clean(data?.message, 3000);

    if (data?.website) return Response.json({ ok: true }); // bot
    if (!name || !message || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return new Response('Invalid input', { status: 400 });
    }

    const brand = env.MAIL_FROM_NAME || 'DMG'; // sender name, subject and heading

    const send = async (payload) => {
      const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': env.BREVO_API_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ sender: { name: brand, email: env.SENDER_EMAIL }, ...payload })
      });
      if (!res.ok) throw new Error(`Brevo ${res.status}: ${await res.text()}`);
    };

    // Save to D1 first, so the enquiry is kept even if email fails.
    try {
      await env.DB.prepare('INSERT INTO enquiries (name, email, message) VALUES (?, ?, ?)')
        .bind(name, email, message)
        .run();
    } catch (err) {
      console.error('D1:', err.message); // still send the emails
    }

    // 1. Notify admin. Replying goes straight to the visitor.
    try {
      await send({
        to: [{ email: env.ADMIN_EMAIL }],
        replyTo: { email },
        subject: `${brand} Contact - ${name}`,
        textContent: `${brand} Contact\n\nName: ${name}\nEmail: ${email}\nMessage: ${message}\n\nWarm regards,\nDMG\n\ndmg.com.au`,
        htmlContent: `<h2>${esc(brand)} Contact</h2><table cellpadding="6" style="border-collapse:collapse">` +
          [['Name', name], ['Email', email], ['Message', message], ['IP', request.headers.get('CF-Connecting-IP') || '']]
            .map(([k, v]) => `<tr><td style="border:1px solid #ddd"><b>${k}</b></td><td style="border:1px solid #ddd">${esc(v)}</td></tr>`).join('') +
          `</table>${signature}`
      });
    } catch (err) {
      console.error(err.message);
      return new Response('Send failed', { status: 502 });
    }

    // 2. Welcome the visitor. Only a cleaned-up name is reused, so links can't be sent through the form.
    try {
      const firstLine = `Hi ${name.replace(/\.(?=\S)/g, '. ').replace(/[^\p{L}\p{M} .'’-]/gu, '').slice(0, 40).trim() || 'there'},`;
      const body = 'Thanks for contacting DMG. We have received your message and will reply soon.';
      await send({
        to: [{ email }],
        replyTo: { email: env.ADMIN_EMAIL },
        subject: 'Welcome to DMG',
        textContent: `${firstLine}\n\n${body}\n\nWarm regards,\nDMG\n\ndmg.com.au`,
        htmlContent: `<p>${esc(firstLine)}</p><p>${body}</p>${signature}`
      });
    } catch (err) {
      console.error(err.message); // the enquiry already reached you
    }

    return Response.json({ ok: true });
  }
};
