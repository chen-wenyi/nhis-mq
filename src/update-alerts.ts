import { Rest } from 'ably';
import { XMLParser } from 'fast-xml-parser';
import { intersection } from 'lodash';
import { DateTime } from 'luxon';
import { MongoClient } from 'mongodb';
import { v1 as uuidv1 } from 'uuid';
import { NHISCHANNEL_EVENTS } from './event';
import { sendMailOnFail, sendMailOnSucceed } from './resend-mail-service';

const dbName = 'natural_hazard_intelligence_summary';
const collectionName = 'issued_alert_entries';

type Alert = {
  identifier: string;
  sent: string;
  references?: string;
  info: {
    // 'category', 'event', 'responseType', 'urgency', 'severity', 'certainty', 'onset', 'expires', 'senderName', 'headline', 'description', 'instruction', 'web', 'parameter', 'area'
    area: {
      areaDesc: string;
      polygon: string[];
    };
    category: string;
    event: string;
    responseType: string;
    urgency: string;
    severity: string;
    certainty: string;
    onset: string;
    expires: string;
    senderName: string;
    headline: string;
    description: string;
    instruction: string;
    web: string;
    parameter: Array<{
      valueName: string;
      value: string;
    }>;
  };
  _history?: Alert[];
};

type CAP = {
  feed: {
    entry?: Array<{
      id: string;
      link: { href: string };
      published: string;
      updated: string;
      title: string;
      summary: string;
    }>;
    updated: string;
  };
};

// Issued Warnings and Watches
type IssuedAlert = {
  id: string;
  sent: DateString;
  event: string;
  responseType: string;
  urgency: string;
  severity: string;
  certainty: string;
  onset: DateString;
  expires: DateString;
  headline: string;
  description: string;
  instruction: string;
  areaDesc: string;
  _status: 'removed' | 'updated' | 'new' | '';
  _history: IssuedAlert[];
  ColourCode?: string;
  ChanceOfUpgrade?: string;
};

type DateString = string; // in ISO format

type IssuedAlertEntriesDocument = {
  updatedAt: Date;
  updatedAtISO: DateString;
  entries: IssuedAlert[];
  insertedAt: Date;
};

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
    clientId: 'nhis-update-issued-alerts',
  });
  const channel = ablyClient.channels.get('nhis-channel');
  await channel.publish(event, { message, failed, stale });
}

export async function updateAlerts() {
  let mongoClient: MongoClient | null = null;
  try {
    await AblyPublishToClient({
      event: NHISCHANNEL_EVENTS.ISSUED_ALERTS_UPDATING,
      message: 'Retrieving Alerts from MetService...',
    });

    mongoClient = new MongoClient(process.env.MONGODB_URI!);

    console.log('*** Event: Querying issued warnings and watches ***');

    const response = fetch('https://alerts.metservice.com/cap/atom');

    const data = await response.then((res) => res.text());
    const parser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: '',
    });
    const { feed } = parser.parse(data) as CAP;

    if (!feed.entry) {
      feed.entry = [];
    }

    // if entry is single object, convert to array
    if (!Array.isArray(feed.entry)) {
      feed.entry = [feed.entry];
    }
    const alerts = await Promise.all(
      feed.entry.map(async (entry) => {
        const alertResponse = await fetch(entry.link.href);
        const alertData = await alertResponse.text();
        const alertObj = parser.parse(alertData);
        const { alert } = alertObj as { alert: Alert };
        console.log(`111 - Fetched Altert is ${JSON.stringify(alert)}`);
        if (alert.references) {
          alert._history = await fetchAlertHistory(alert.identifier);
        } else {
          alert._history = [];
        }
        return alert;
      }),
    );

    const issuedWarningsAndWatches: IssuedAlert[] = alerts.map((alert) =>
      convertAlertToIssuedAlert(alert),
    );

    await mongoClient.connect();
    const db = mongoClient.db(dbName);

    const collection =
      db.collection<IssuedAlertEntriesDocument>(collectionName);

    const latestRecord = await collection.findOne(
      {},
      {
        sort: { insertedAt: -1 },
      },
    );

    console.log(`${feed.updated} - Queried feed updated at`);
    console.log(
      `${latestRecord?.updatedAtISO} - Latest Feed from DB updated at`,
    );

    if (latestRecord?.updatedAtISO === feed.updated) {
      console.log('Result: Same feed, no update needed.');
      await AblyPublishToClient({
        event: NHISCHANNEL_EVENTS.ISSUED_ALERTS_UPDATED,
        message: 'All up to date',
        failed: false,
        stale: false,
      });
    } else if (latestRecord) {
      // different updatedAt, need to check if same day
      const newFeedUpdatedAt = DateTime.fromISO(feed.updated, {
        setZone: true,
      });
      const previousFeedUpdatedAt = DateTime.fromISO(
        latestRecord.updatedAtISO,
        { setZone: true },
      );

      const newFeedUpdatedAtFormatted = newFeedUpdatedAt.toFormat('yyyyLLdd');
      const previousFeedUpdatedAtFormatted =
        previousFeedUpdatedAt.toFormat('yyyyLLdd');

      console.log(
        'checking newFeedUpdatedAt timezone:',
        newFeedUpdatedAt.zoneName,
      );
      console.log(
        'checking previousFeedUpdatedAt timezone:',
        previousFeedUpdatedAt.zoneName,
      );

      console.log(
        'Comparing new feed update dates:',
        newFeedUpdatedAtFormatted,
        'and previous feed update dates:',
        previousFeedUpdatedAtFormatted,
      );

      console.log(
        'Result: Different feed updatedAt detected, Comparing dates.',
      );

      if (
        // same day month and year
        newFeedUpdatedAtFormatted === previousFeedUpdatedAtFormatted
      ) {
        console.log(
          'Same day update detected. Updating existing entries with new statuses and inserting new record.',
        );
        await collection.insertOne({
          updatedAt: new Date(feed.updated),
          updatedAtISO: feed.updated,
          entries: updateStatus(issuedWarningsAndWatches, latestRecord.entries),
          insertedAt: new Date(),
        });
        await AblyPublishToClient({
          event: NHISCHANNEL_EVENTS.ISSUED_ALERTS_UPDATED,
          message: 'New info available',
          failed: false,
          stale: true,
        });
        const message = `
Issued warnings and watches updated in database.

Feed updated at: ${feed.updated}

Number of entries: ${issuedWarningsAndWatches.length}        
        `;
        await sendMailOnSucceed(message);
      } else {
        console.log('Result: New day update detected. Inserting new entries.');
        // new day
        await collection.insertOne({
          updatedAt: new Date(feed.updated),
          updatedAtISO: feed.updated,
          entries: issuedWarningsAndWatches.map((i) => ({
            ...i,
            _status: 'new',
          })),
          insertedAt: new Date(),
        });
        await AblyPublishToClient({
          event: NHISCHANNEL_EVENTS.ISSUED_ALERTS_UPDATED,
          message: 'New info available',
          failed: false,
          stale: true,
        });
        const message = `
Today's issued warnings and watches inserted in database.

Feed updated at: ${feed.updated}

Number of entries: ${issuedWarningsAndWatches.length}        
        `;
        await sendMailOnSucceed(message);
      }
    } else {
      console.log('No existing data found. Inserting initial data.');
      await collection.insertOne({
        updatedAt: new Date(feed.updated),
        updatedAtISO: feed.updated,
        entries: issuedWarningsAndWatches.map((i) => ({
          ...i,
          _status: 'new',
        })),
        insertedAt: new Date(),
      });
      await AblyPublishToClient({
        event: NHISCHANNEL_EVENTS.ISSUED_ALERTS_UPDATED,
        message: 'New info available',
        failed: false,
        stale: true,
      });
      const message = `
Initial issued warnings and watches data inserted into database.

Feed updated at: ${feed.updated}

Number of entries: ${issuedWarningsAndWatches.length}        
      `;
      await sendMailOnSucceed(message);
    }
    console.log('*** Finished querying issued warnings and watches ***');
  } catch (error) {
    await AblyPublishToClient({
      event: NHISCHANNEL_EVENTS.ISSUED_ALERTS_UPDATED,
      message: 'Failed to update Issued Alerts, try again later.',
      failed: true,
    });

    const digest = uuidv1();
    const errorMessage = `
Error occurred while updating issued warnings and watches.

Digest: ${digest}

${error}`;
    console.error(errorMessage);
    await sendMailOnFail(errorMessage);
  } finally {
    if (mongoClient) {
      await mongoClient.close();
    }
  }
}

async function fetchAlertById(id: string): Promise<Alert> {
  const alertResponse = await fetch(
    `https://alerts.metservice.com/cap/alert?id=${id}`,
  );
  const alertData = await alertResponse.text();
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '',
  });
  const { alert } = parser.parse(alertData);

  return alert as Alert;
}

async function fetchAlertHistory(id: string): Promise<Alert[]> {
  const history: Alert[] = [];
  let currentId: string = id;

  while (currentId) {
    const alert = await fetchAlertById(currentId);
    history.push(alert);

    // Get the reference ID from the alert (if exists)
    console.log(`222 - Fetched Altert is ${JSON.stringify(alert)}`);
    if (alert.references) {
      // references format: "sender,identifier,sent"
      currentId = alert.references.split(',')[1];
    } else {
      currentId = '';
    }
  }

  return history;
}

function convertAlertToIssuedAlert(alert: Alert): IssuedAlert {
  const _history =
    alert._history?.map((histAlert) => {
      return convertAlertToIssuedAlert(histAlert);
    }) || [];
  return {
    id: alert.identifier,
    sent: alert.sent,
    event: alert.info.event,
    responseType: alert.info.responseType,
    urgency: alert.info.urgency,
    severity: alert.info.severity,
    certainty: alert.info.certainty,
    onset: alert.info.onset,
    expires: alert.info.expires,
    headline: alert.info.headline,
    description: alert.info.description,
    instruction: alert.info.instruction,
    areaDesc: alert.info.area.areaDesc,
    ColourCode: getColourCode(alert),
    ChanceOfUpgrade: getChanceOfUpgrade(alert),
    _status: '',
    _history,
  };
}

function getColourCode(alert: Alert): string | undefined {
  return alert.info.parameter.find((p) => p.valueName === 'ColourCode')?.value;
}

function getChanceOfUpgrade(alert: Alert): string | undefined {
  return alert.info.parameter.find((p) => p.valueName === 'ChanceOfUpgrade')
    ?.value;
}

function updateStatus(
  newEntries: IssuedAlert[],
  oldEntries: IssuedAlert[],
): IssuedAlert[] {
  const newIds = newEntries.map((e) => e.id);
  const oldIds = oldEntries.map((e) => e.id);

  console.log('New IDs:', newIds);
  console.log('Old IDs:', oldIds);

  const updatedEntries: IssuedAlert[] = newEntries.map((entry) => {
    if (!oldIds.includes(entry.id)) {
      if (
        intersection(
          oldIds,
          entry._history.map((h) => h.id),
        ).length > 0
      ) {
        // oldIds exist in entry history ids
        return { ...entry, _status: 'updated' };
      } else {
        return { ...entry, _status: 'new' };
      }
    }
    return entry;
  });

  const allIds = [
    ...newIds,
    ...newEntries.flatMap(({ _history }) => _history.map((h) => h.id)),
  ];

  oldEntries
    .filter((entry) => !allIds.includes(entry.id))
    .forEach((removedEntry) => {
      updatedEntries.push({ ...removedEntry, _status: 'removed' });
    });

  return updatedEntries;
}
