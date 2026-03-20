import { Rest } from 'ably';
import axios from 'axios';
import { MongoClient } from 'mongodb';
import { v1 as uuidv1 } from 'uuid';
import { EVENT, NHISCHANNEL_EVENTS } from './event';
import { sendMailOnFail } from './resend-mail-service';

const dbName = 'natural_hazard_intelligence_summary';
const collectionName = 'severe_weather_outlook';

type Doc = {
  insertedAt: Date;
  issuedDate: string;
  outlookItems: {
    date: string;
    outlook: string;
  }[];
};

export async function updateSevereWeatherOutlook() {
  await AblyPublishToClient({
    event: NHISCHANNEL_EVENTS.SEVERE_WEATHER_OUTLOOK_UPDATING,
    message: 'Retrieving Outlook from MetService...',
  });

  const mongoClient = new MongoClient(process.env.MONGODB_URI!);
  try {
    const scrappedOutlook = (await scrapeSevereWeatherOutlook()).data;
    const scrapedIssuedDate = scrappedOutlook.issuedDate;

    await mongoClient.connect();
    const collection = mongoClient.db(dbName).collection<Doc>(collectionName);
    const lastDBOutlook = await collection.findOne(
      {},
      { sort: { insertedAt: -1 } },
    );

    if (!lastDBOutlook) {
      console.log('No existing Severe Weather Outlook data found in DB.');
      const result = await collection.insertOne({
        ...scrappedOutlook,
        insertedAt: new Date(),
      });
      const id = result.insertedId.toString();
      console.log('Initial Severe Weather Outlook data inserted with id: ', id);

      await AblyPublishToClient({
        event: NHISCHANNEL_EVENTS.SEVERE_WEATHER_OUTLOOK_UPDATED,
        message: 'New info available',
        stale: true,
      });

      await AblyPublishToAISummary(
        id,
        'Triggered by initial severe weather outlook',
      );
    } else {
      console.log(
        `${lastDBOutlook.issuedDate} - DB last Severe Weather Outlook Issued Date`,
      );
      console.log(
        `${scrapedIssuedDate} - Scrapped Severe Weather Outlook Issued Date`,
      );
      if (scrapedIssuedDate !== lastDBOutlook.issuedDate) {
        console.log('New Severe Weather Outlook data found. Updating DB...');
        const result = await collection.insertOne({
          ...scrappedOutlook,
          insertedAt: new Date(),
        });
        const id = result.insertedId.toString();
        console.log('New Severe Weather Outlook data inserted with id: ', id);

        await AblyPublishToClient({
          event: NHISCHANNEL_EVENTS.SEVERE_WEATHER_OUTLOOK_UPDATED,
          message: 'New info available',
          stale: true,
        });

        await AblyPublishToAISummary(
          id,
          'Triggered by new severe weather outlook',
        );
      } else {
        await AblyPublishToClient({
          event: NHISCHANNEL_EVENTS.SEVERE_WEATHER_OUTLOOK_UPDATED,
          message: 'All up to date',
          stale: false,
        });
        console.log('Severe Weather Outlook is already up-to-date.');
      }
    }
  } catch (error) {
    await AblyPublishToClient({
      event: NHISCHANNEL_EVENTS.SEVERE_WEATHER_OUTLOOK_UPDATED,
      message: `Failed to update Severe Weather Outlook, try again later.`,
      failed: true,
    });

    const digest = uuidv1();
    const errorMessage = `
Error occurred while updating Severe Weather Outlook.

Digest: ${digest}

${error}`;
    console.error(errorMessage);
    await sendMailOnFail(errorMessage);
  } finally {
    await mongoClient.close();
  }
}

function scrapeSevereWeatherOutlook() {
  return axios<{
    issuedDate: string;
    outlookItems: { date: string; outlook: string }[];
  }>('https://nhis-services-production.up.railway.app/severe-weather-outlook'); // http://nhis-services.railway.internal/severe-weather-outlook
}

async function AblyPublishToAISummary(id: string, reason: string) {
  const ablyClient = new Rest({
    key: process.env.ABLY_API_KEY,
    clientId: 'nhis-update-severe-weather-outlook',
  });
  const channel = ablyClient.channels.get('nhis-update');
  await channel.publish(EVENT.GENERATE_SEVERE_WEATHER_OUTLOOK_SUMMARY, {
    outlookRefId: id,
    reason,
  });
}

async function AblyPublishToClient({
  event,
  message,
  failed = false,
  stale = false,
}: {
  event: string;
  message: string;
  failed?: boolean;
  stale?: boolean;
}) {
  const ablyClient = new Rest({
    key: process.env.ABLY_API_KEY,
    clientId: 'nhis-update-severe-weather-outlook',
  });
  const channel = ablyClient.channels.get('nhis-channel');
  await channel.publish(event, { message, failed, stale });
}
