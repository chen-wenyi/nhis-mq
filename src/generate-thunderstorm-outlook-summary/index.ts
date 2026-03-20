import { Rest } from 'ably';
import { DateTime } from 'luxon';
import { Db, MongoClient, ObjectId, WithId } from 'mongodb';
import OpenAI from 'openai';
import { zodResponseFormat } from 'openai/helpers/zod';
import { v1 as uuidv1 } from 'uuid';
import { NHISCHANNEL_EVENTS } from '../event';
import { sendMailOnFail, sendMailOnSucceed } from '../resend-mail-service';
import { createUserPrompt, systemPrompt } from './prompt';
import { ThunderstormAISummarySchema } from './schema';

const dbName = 'natural_hazard_intelligence_summary';
const collectionName = 'thunderstorm_outlook';
const ai_collectionName = 'ai_thunderstorm_outlook_summary';

type ThunderstormOutlookDoc = {
  insertedAt: Date;
  items: {
    header: string;
    outlook: string;
    issuedDate: string;
  }[];
  refIssuedDates: string[];
};
type AIThunderstormOutlookSummaryDocument = {
  outlookRefId: string;
  genReason: string;
  generatedAt: Date;
  generatedAtISO: string;
  content: {
    summary: {
      risk: 'Minimal' | 'Low' | 'Moderate' | 'High';
      areas: string[];
      when: string[];
      quotes: string[];
      keywords: string[];
    }[];
    date: string;
  }[];
};

export async function generateThunderstormOutlookSummary(
  outlookRefId: string,
  reason: string,
) {
  console.log('****** Generating thunderstorm outlook AI summary ******');
  console.log(`Reason for generation: ${reason}`);
  console.log(`Thunderstorm outlook Id: ${outlookRefId}`);
  let mongoClient: MongoClient | null = null;
  try {
    mongoClient = new MongoClient(process.env.MONGODB_URI!);
    await mongoClient.connect();
    const db = mongoClient.db(dbName);
    const collection = db.collection<ThunderstormOutlookDoc>(collectionName);
    const outlook = await collection.findOne({
      _id: new ObjectId(outlookRefId),
    });
    if (outlook) {
      await AIGeneration(outlook, reason, db);
      const message = `
New Thunderstorm outlook AI summary generated!

Reason: ${reason}

Thunderstorm Outlook Id: ${outlookRefId}
      `;
      await sendMailOnSucceed(message);
    } else {
      throw new Error('No thunderstorm outlook document found in database.');
    }
  } catch (error) {
    const digest = uuidv1();
    const errorMessage = `
Error occurred while generating thunderstorm outlook AI summary.

Digest: ${digest}

${error}`;
    console.error(errorMessage);
    await sendMailOnFail(errorMessage);
  } finally {
    if (mongoClient) {
      await mongoClient.close();
    }
    console.log(
      '********* End Generating thunderstorm outlook AI summary *********',
    );
  }
}

async function AIGeneration(
  outlook: WithId<ThunderstormOutlookDoc>,
  reason: string,
  db: Db,
) {
  const ablyClient = new Rest({
    key: process.env.ABLY_API_KEY,
    clientId: 'nhis-server',
  });
  const channel = ablyClient.channels.get('nhis-channel');
  await channel.publish(
    NHISCHANNEL_EVENTS.AI_THUNDERSTORM_OUTLOOK_SUMMARY_GENERATING,
    outlook._id.toString(),
  );
  console.log('--- Start Generating AI Summary ---');
  const ai_resps = await Promise.all(
    outlook.items.map((item) => {
      return invokeChatCompletion(item.outlook);
    }),
  );
  console.log('AI Summary generated.');

  const generatedAt = new Date();
  const collection =
    db.collection<AIThunderstormOutlookSummaryDocument>(ai_collectionName);
  await collection.insertOne({
    outlookRefId: outlook._id.toString(),
    genReason: reason,
    generatedAt: generatedAt,
    generatedAtISO:
      DateTime.fromJSDate(generatedAt).setZone('Pacific/Auckland').toISO() ||
      '',
    content: ai_resps.map((summary, idx) => ({
      summary,
      date: outlook.items[idx].header,
    })),
  });
  console.log('Collection: ai_thunderstorm_outlook_summary updated.');
  await channel.publish(
    NHISCHANNEL_EVENTS.AI_THUNDERSTORM_OUTLOOK_SUMMARY_GENERATED,
    outlook._id.toString(),
  );
  console.log('Channel message sent.');
  console.log('--- End Generating AI Summary ---');
}

async function invokeChatCompletion(outlook: string) {
  const client = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY,
  });
  const response = await client.chat.completions.parse({
    model: 'gpt-5-mini',
    reasoning_effort: 'low',
    messages: [
      {
        role: 'system',
        content: systemPrompt,
      },
      {
        role: 'user',
        content: createUserPrompt(outlook),
      },
    ],
    response_format: zodResponseFormat(
      ThunderstormAISummarySchema,
      'ThunderstormAISummary',
    ),
  });
  return response.choices[0].message.parsed?.outlooks || [];
}
