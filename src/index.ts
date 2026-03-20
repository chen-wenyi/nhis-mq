// import 'dotenv/config';

import { Realtime } from 'ably';
import amqplib from 'amqplib/callback_api';
import { EVENT } from './event';
import { generateSevereWeatherOutlookSummary } from './gen-severe-weather-outlook-summary';
import { generateThunderstormOutlookSummary } from './generate-thunderstorm-outlook-summary';
import { updateAlerts } from './update-alerts';
import { updateSevereWeatherOutlook } from './update-severe-weather';
import { updateThunderstormOutlook } from './update-thunderstorm';

const url = `amqps://${process.env.ABLY_API_KEY}@us-east-1-a-queue.ably.io:5671/shared`;

amqplib.connect(url, (err, conn) => {
  if (err) throw err;
  console.log('Connected to the message broker');
  conn.createChannel((err, ch) => {
    if (err) throw err;
    console.log('Channel created');
    // You can now use the channel (ch) to interact with the message broker
    ch.consume('W_us2Q:nhis-queue', async (item) => {
      // only listen to nhis-update: https://ably.com/accounts/aHwgrA/apps/W_us2Q/integrations
      if (item !== null) {
        const decodedEnvelope = JSON.parse(item.content.toString());
        const messages = await Realtime.Message.fromEncodedArray(
          decodedEnvelope.messages,
        );
        for (const message of messages) {
          switch (message.name) {
            case EVENT.UPDATE_ISSUED_ALERTS:
              console.log('Received UPDATE_ISSUED_ALERTS event');
              await updateAlerts();
              break;
            case EVENT.UPDATE_THUNDERSTORM_OUTLOOK:
              console.log('Received UPDATE_THUNDERSTORM_OUTLOOK event');
              await updateThunderstormOutlook();
              break;
            case EVENT.GENERATE_THUNDERSTORM_OUTLOOK_SUMMARY:
              console.log(
                'Received GENERATE_THUNDERSTORM_OUTLOOK_SUMMARY event',
              );
              await generateThunderstormOutlookSummary(
                message.data.outlookRefId,
                message.data.reason,
              );
              break;
            case EVENT.UPDATE_SEVERE_WEATHER_OUTLOOK:
              console.log('Received UPDATE_SEVERE_WEATHER_OUTLOOK event');
              await updateSevereWeatherOutlook();
              break;
            case EVENT.GENERATE_SEVERE_WEATHER_OUTLOOK_SUMMARY:
              console.log(
                'Received GENERATE_SEVERE_WEATHER_OUTLOOK_SUMMARY event',
              );
              await generateSevereWeatherOutlookSummary(
                message.data.outlookRefId,
                message.data.reason,
              );
              break;
            default:
              console.log('Unknown event type:', message.name);
          }
        }
        ch.ack(item);
      }
    });
  });
});
