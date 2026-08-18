const sgMail = require('@sendgrid/mail');
sgMail.setApiKey(process.env.SENDGRID_API_KEY);
async function sendEmail(event) { return sgMail.send({ to: event.to, from: 'hello@nebula.example', subject: event.subject, text: event.body }); }
module.exports = { sendEmail };
