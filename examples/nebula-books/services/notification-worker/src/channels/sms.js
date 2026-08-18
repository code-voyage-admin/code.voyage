const twilio = require('twilio');
const client = twilio(process.env.TWILIO_SID, process.env.TWILIO_TOKEN);
async function sendSms(event) { return client.messages.create({ to: event.to, from: '+10000000000', body: event.body }); }
module.exports = { sendSms };
