import { MongoClient, MongoServerError, type Db } from 'mongodb';

import type { AppConfig, AuthorizedUserDocument, KnowledgeDocument, MessageDocument } from './types.js';

export class MongoDbContext {
  private clientPromise: Promise<MongoClient> | null = null;
  private databasePromise: Promise<Db> | null = null;
  private alertIndex: Promise<string> | null = null;

  constructor(private readonly config: AppConfig['mongo']) {}

  get isConfigured(): boolean {
    return Boolean(this.config.connectionString);
  }

  async getDatabase(): Promise<Db> {
    if (!this.isConfigured) {
      throw new Error('MongoDB connection string is not configured.');
    }

    if (!this.databasePromise) {
      this.databasePromise = this.getClient().then((client) => client.db(this.config.databaseName));
    }

    return this.databasePromise;
  }

  async getKnowledgeCollection() {
    return (await this.getDatabase()).collection<KnowledgeDocument>('knowledge_base');
  }

  async getMessagesCollection() {
    return (await this.getDatabase()).collection<MessageDocument>('messages');
  }

  async getAuthorizedUsersCollection() {
    return (await this.getDatabase()).collection<AuthorizedUserDocument>('authorized_users');
  }

  async latestGopsInteraction(psid: string): Promise<Date | null> {
    const db = await this.getDatabase();
    const record = await db.collection<{ _id: string; latestAt: Date }>('gops_messenger_interactions')
      .findOne({ _id: psid });
    return record?.latestAt ?? null;
  }

  async recordGopsInteraction(psid: string, at: Date): Promise<void> {
    const db = await this.getDatabase();
    await db.collection<{ _id: string; latestAt: Date }>('gops_messenger_interactions')
      .updateOne({ _id: psid }, { $max: { latestAt: at } }, { upsert: true });
  }

  async claimGopsAlert(eventId: string, expiresAt: Date): Promise<boolean> {
    const db = await this.getDatabase();
    const deliveries = db.collection<{ _id: string; expiresAt: Date }>('gops_messenger_deliveries');
    this.alertIndex ??= deliveries.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }).catch((error) => {
      this.alertIndex = null;
      throw error;
    });
    await this.alertIndex;
    try {
      await deliveries.insertOne({ _id: eventId, expiresAt });
      return true;
    } catch (error) {
      if (error instanceof MongoServerError && error.code === 11000) return false;
      throw error;
    }
  }

  async close(): Promise<void> {
    if (!this.clientPromise) {
      return;
    }

    const client = await this.clientPromise;
    await client.close();
    this.clientPromise = null;
    this.databasePromise = null;
    this.alertIndex = null;
  }

  private async getClient(): Promise<MongoClient> {
    if (!this.clientPromise) {
      const client = new MongoClient(this.config.connectionString, {
        serverSelectionTimeoutMS: 10_000
      });
      this.clientPromise = client.connect();
    }

    return this.clientPromise;
  }
}
