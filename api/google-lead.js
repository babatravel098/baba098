const { createHash, timingSafeEqual } = require('node:crypto');

function digest(value) {
  return createHash('sha256').update(value).digest();
}

module.exports = async function googleLead(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).end();
  const { GOOGLE_LEAD_KEY, TOUR_API_URL, TOUR_API_SECRET } = process.env;
  if (!GOOGLE_LEAD_KEY || !TOUR_API_SECRET ||
      !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(TOUR_API_URL || '')) {
    return res.status(503).end();
  }
  const data = req.body;
  if (typeof data?.google_key !== 'string' ||
      !timingSafeEqual(digest(data.google_key), digest(GOOGLE_LEAD_KEY))) {
    return res.status(403).end();
  }
  if (typeof data.lead_id !== 'string' || !data.lead_id.trim() || !Array.isArray(data.user_column_data)) {
    return res.status(400).end();
  }
  function field(id) {
    const value = data.user_column_data.find(item => item?.column_id === id)?.string_value;
    return typeof value === 'string' ? value.trim() : '';
  }
  const name = field('FULL_NAME') || [field('FIRST_NAME'), field('LAST_NAME')].join(' ').trim();
  const phone = field('PHONE_NUMBER').replace(/[ ()-]/g, '');
  if (!/^\+?\d{7,15}$/.test(phone)) return res.status(400).end();
  const source = data.is_test === true ? 'Google Ads TEST' : 'Google Ads';
  const hash = digest(source + ':' + data.lead_id).toString('hex');
  const id = 'manual:' + [hash.slice(0,8), hash.slice(8,12), hash.slice(12,16),
    hash.slice(16,20), hash.slice(20,32)].join('-');
  const lead = {
    id, name: name.replace(/^[=+@-]+/, '').slice(0,100) || source, phone,
    stage: 'New', due: '', note: source + ' | Gorakhpur taxi / Nepal tour',
    lastMessage: source + ' | Callback requested'
  };
  async function request(action, fields = {}) {
    const response = await fetch(TOUR_API_URL, {
      method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ action, secret: TOUR_API_SECRET, ...fields }),
      signal: AbortSignal.timeout(9000)
    });
    if (!response.ok) throw new Error('Storage unavailable');
    const result = await response.json();
    if (result?.ok !== true) throw new Error('Storage rejected request');
    return result;
  }
  try {
    // A retry must not reset follow-up notes or a booking to New.
    const inbox = await request('socialInbox');
    if (!inbox.leads.some(item => item.id === id)) {
      await request('socialSaveLead', { lead });
    }
    return res.status(200).json({});
  } catch {
    return res.status(502).end();
  }
};
