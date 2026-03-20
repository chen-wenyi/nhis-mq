import { Rest } from 'ably';
import axios from 'axios';
import { MongoClient } from 'mongodb';
import { v1 as uuidv1 } from 'uuid';
import { EVENT, NHISCHANNEL_EVENTS } from './event';
import { sendMailOnFail } from './resend-mail-service';

const dbName = 'natural_hazard_intelligence_summary';
const collectionName = 'thunderstorm_outlook';

type Doc = {
  insertedAt: Date;
  items: {
    header: string;
    outlook: string;
    issuedDate: string;
  }[];
  refIssuedDates: string[];
};

export async function updateThunderstormOutlook() {
  let mongoClient: MongoClient | null = null;

  try {
    await AblyPublishToClient({
      event: NHISCHANNEL_EVENTS.THUNDERSTORM_OUTLOOK_UPDATING,
      message: 'Retrieving Outlook from MetService...',
    });
    mongoClient = new MongoClient(process.env.MONGODB_URI!);
    const scrappedOutlook = (await scrapeThunderstormOutlook()).data;
    const scrapedIssuedDates = scrappedOutlook.map(
      ({ issuedDate }) => issuedDate,
    );
    await mongoClient.connect();
    const collection = mongoClient.db(dbName).collection<Doc>(collectionName);
    const lastDBOutlook = await collection.findOne(
      {},
      { sort: { insertedAt: -1 } },
    );

    if (!lastDBOutlook) {
      console.log('No existing Thunderstorm Outlook data found in DB.');
      const result = await collection.insertOne({
        insertedAt: new Date(),
        refIssuedDates: scrapedIssuedDates,
        items: scrappedOutlook,
      });
      const id = result.insertedId.toString();
      console.log('Initial Thunderstorm Outlook data inserted with id: ', id);

      await AblyPublishToClient({
        event: NHISCHANNEL_EVENTS.THUNDERSTORM_OUTLOOK_UPDATED,
        message: 'New info available',
        failed: false,
        stale: true,
      });

      await AblyPublishToAISummary(
        id,
        'Triggered by initial thunderstorm outlook',
      );
    } else {
      console.log(
        `${lastDBOutlook.refIssuedDates} - DB last Thunderstorm Outlook Issued Dates`,
      );
      console.log(
        `${scrapedIssuedDates} - Scrapped Thunderstorm Outlook Issued Dates`,
      );
      if (
        scrapedIssuedDates.toString() !==
        lastDBOutlook.refIssuedDates.toString()
      ) {
        console.log('New Thunderstorm Outlook data found. Updating DB...');
        const result = await collection.insertOne({
          insertedAt: new Date(),
          refIssuedDates: scrapedIssuedDates,
          items: scrappedOutlook,
        });
        const id = result.insertedId.toString();
        await AblyPublishToAISummary(
          id,
          'Triggered by new thunderstorm outlook',
        );
        console.log('New Thunderstorm Outlook data inserted with id: ', id);

        await AblyPublishToClient({
          event: NHISCHANNEL_EVENTS.THUNDERSTORM_OUTLOOK_UPDATED,
          message: 'New info available',
          failed: false,
          stale: true,
        });
      } else {
        console.log(
          'Thunderstorm Outlook data is already up-to-date. No update needed.',
        );
        await AblyPublishToClient({
          event: NHISCHANNEL_EVENTS.THUNDERSTORM_OUTLOOK_UPDATED,
          message: 'All up to date',
          failed: false,
          stale: false,
        });
      }
    }
  } catch (error) {
    await AblyPublishToClient({
      event: NHISCHANNEL_EVENTS.THUNDERSTORM_OUTLOOK_UPDATED,
      message: 'Failed to update Thunderstorm Outlook, try again later.',
      failed: true,
    });

    const digest = uuidv1();
    const errorMessage = `
Error occurred while updating Thunderstorm Outlook.

Digest: ${digest}

${error}`;
    console.error(errorMessage);
    await sendMailOnFail(errorMessage);
  } finally {
    await mongoClient.close();
  }
}

async function AblyPublishToAISummary(id: string, reason: string) {
  const ablyClient = new Rest({
    key: process.env.ABLY_API_KEY,
    clientId: 'nhis-update-thunderstorm-outlook',
  });
  const channel = ablyClient.channels.get('nhis-update');
  await channel.publish(EVENT.GENERATE_THUNDERSTORM_OUTLOOK_SUMMARY, {
    outlookRefId: id,
    reason,
  });
}

function scrapeThunderstormOutlook() {
  return axios<
    {
      header: string;
      outlook: string;
      issuedDate: string;
    }[]
  >('https://nhis-services-production.up.railway.app/thunderstorm-outlook'); // http://nhis-services.railway.internal/thunderstorm-outlook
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
    clientId: 'nhis-update-thunderstorm-outlook',
  });
  const channel = ablyClient.channels.get('nhis-channel');
  await channel.publish(event, { message, failed, stale });
}
