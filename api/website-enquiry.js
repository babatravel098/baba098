const { createHash, timingSafeEqual } = require('node:crypto');

const serviceNames = {
  'gorakhpur-taxi': 'Gorakhpur Taxi',
  'nepal-tour': 'Nepal Tour'
};
const fingerprint = value => createHash('sha256').update(value).digest();
const tidy = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';

async function sendWebsiteAlert(service, leadId, deadline) {
  const { WEBSITE_WHATSAPP_TOKEN, WEBSITE_WHATSAPP_PHONE_ID, WEBSITE_WHATSAPP_TEMPLATE } = process.env;
  if (!WEBSITE_WHATSAPP_TOKEN || !/^\d+$/.test(WEBSITE_WHATSAPP_PHONE_ID || '') ||
      !/^[a-z0-9_]+$/.test(WEBSITE_WHATSAPP_TEMPLATE || '')) return;

  const timeout = Math.min(3500, deadline - Date.now());
  if (timeout < 500) {
    console.warn('Website WhatsApp alert skipped: time budget exhausted', leadId);
    return;
  }
  try {
    const response = await fetch('https://graph.facebook.com/v27.0/' + WEBSITE_WHATSAPP_PHONE_ID + '/messages', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + WEBSITE_WHATSAPP_TOKEN,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: '919026060471',
        type: 'template',
        template: {
          name: WEBSITE_WHATSAPP_TEMPLATE,
          language: { code: 'en' },
          components: [{ type: 'body', parameters: [{ type: 'text', text: service }] }]
        }
      }),
      signal: AbortSignal.timeout(timeout)
    });
    const result = await response.json();
    const messageId = result?.messages?.[0]?.id;
    if (response.ok && typeof messageId === 'string' && /^wamid\.[A-Za-z0-9_+=/-]+$/.test(messageId)) {
      console.info('Website WhatsApp alert accepted', leadId, messageId);
      return;
    }
    const code = Number.isSafeInteger(result?.error?.code) ? result.error.code : response.status;
    console.warn('Website WhatsApp alert rejected', leadId, code);
  } catch {
    console.warn('Website WhatsApp alert response unavailable', leadId);
  }
}

module.exports = async function websiteEnquiry(req, res) {
  const deadline = Date.now() + 12500;
  res.setHeader('Cache-Control', 'no-store');
  const respond = (status, ok = false) => res.status(status).json({ ok });
  if (req.method !== 'POST') return respond(405);
  const { WEBSITE_ENQUIRY_KEY, TOUR_API_URL, TOUR_API_SECRET } = process.env;
  if (!WEBSITE_ENQUIRY_KEY || WEBSITE_ENQUIRY_KEY.length < 32 || !TOUR_API_SECRET ||
      !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(TOUR_API_URL || '')) {
    return respond(503);
  }
  const authorization = req.headers.authorization;
  if (typeof authorization !== 'string' ||
      !timingSafeEqual(fingerprint(authorization), fingerprint('Bearer ' + WEBSITE_ENQUIRY_KEY))) {
    return respond(403);
  }

  const { service, requestId, name, phone, details, travelDate, passengers, website } = req.body || {};
  const customer = tidy(name, 100).replace(/^[=+@-]+/, '').trim();
  const mobile = tidy(phone, 22).replace(/[ ()-]/g, '');
  if (website || !Object.hasOwn(serviceNames, service) || typeof requestId !== 'string' ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(requestId) ||
      !customer || !/^\+?\d{7,15}$/.test(mobile)) return respond(400);

  const tripDate = typeof travelDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(travelDate) ? travelDate : '';
  const groupSize = Number(passengers);
  const label = 'Website | ' + serviceNames[service];
  const lead = {
    id: 'manual:website-' + requestId.toLowerCase(),
    name: customer, phone: mobile, stage: 'New', due: '',
    lastMessage: label + ' | Callback requested',
    note: [label, tripDate, Number.isInteger(groupSize) && groupSize >= 1 && groupSize <= 100
      ? groupSize + ' passengers' : '', tidy(details, 240)].filter(Boolean).join(' | ')
  };
  try {
    async function storage(action, fields = {}) {
      const response = await fetch(TOUR_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, secret: TOUR_API_SECRET, ...fields }),
        signal: AbortSignal.timeout(6000)
      });
      const result = response.ok && await response.json();
      if (result?.ok !== true) throw new Error('Storage unavailable');
      return result;
    }
    const inbox = await storage('socialInbox');
    if (!inbox.leads.some(record => record.id === lead.id)) {
      await storage('socialSaveLead', { lead });
      await sendWebsiteAlert(serviceNames[service], lead.id, deadline);
    }
    return respond(200, true);
  } catch {
    return respond(502);
  }
};
