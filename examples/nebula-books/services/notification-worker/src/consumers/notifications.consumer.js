const amqp = require('amqplib');
const { sendEmail } = require('../channels/email');
const { sendSms } = require('../channels/sms');
async function startNotificationConsumer() {
  const conn = await amqp.connect(process.env.RABBITMQ_URL);
  const channel = await conn.createChannel();
  await channel.assertQueue('notifications');
  channel.consume('notifications', async (msg) => {
    const event = JSON.parse(msg.content.toString());
    if (event.channel === 'sms') await sendSms(event); else await sendEmail(event);
    channel.ack(msg);
  });
}
module.exports = { startNotificationConsumer };
