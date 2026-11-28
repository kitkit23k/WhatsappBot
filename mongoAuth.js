<<<<<<< HEAD
import { BufferJSON, initAuthCreds, proto } from '@whiskeysockets/baileys';

const serialize = (value) => JSON.stringify(value, BufferJSON.replacer);
const deserialize = (value) => JSON.parse(value, BufferJSON.reviver);

export async function useMongoAuthState(col) {
  const credsDoc = await col.findOne({ _id: 'creds' });
  const creds = credsDoc ? deserialize(credsDoc.value) : initAuthCreds();

  const state = {
    creds,
    keys: {
      async get(type, ids) {
        const documents = await col
          .find({ _id: { $in: ids.map((id) => `${type}-${id}`) } })
          .toArray();
        const stored = new Map(
          documents.map((document) => [document._id, deserialize(document.value)]),
        );

        return Object.fromEntries(
          ids
            .filter((id) => stored.has(`${type}-${id}`))
            .map((id) => {
              const value = stored.get(`${type}-${id}`);
              return [
                id,
                type === 'app-state-sync-key'
                  ? proto.Message.AppStateSyncKeyData.fromObject(value)
                  : value,
              ];
            }),
        );
      },
      async set(data) {
        const operations = [];

        for (const [type, entries] of Object.entries(data)) {
          for (const [id, value] of Object.entries(entries)) {
            const key = `${type}-${id}`;
            if (value === null) {
              operations.push(col.deleteOne({ _id: key }));
            } else {
              operations.push(
                col.replaceOne(
                  { _id: key },
                  { _id: key, value: serialize(value) },
                  { upsert: true },
                ),
              );
            }
          }
        }

        await Promise.all(operations);
      },
    },
  };

  const saveCreds = () =>
    col.replaceOne(
      { _id: 'creds' },
      { _id: 'creds', value: serialize(creds) },
      { upsert: true },
    );

  return { state, saveCreds };
}
=======
import { BufferJSON, initAuthCreds, proto } from '@whiskeysockets/baileys';

const serialize = (value) => JSON.stringify(value, BufferJSON.replacer);
const deserialize = (value) => JSON.parse(value, BufferJSON.reviver);

export async function useMongoAuthState(col) {
  const credsDoc = await col.findOne({ _id: 'creds' });
  const creds = credsDoc ? deserialize(credsDoc.value) : initAuthCreds();

  const state = {
    creds,
    keys: {
      async get(type, ids) {
        const documents = await col
          .find({ _id: { $in: ids.map((id) => `${type}-${id}`) } })
          .toArray();
        const stored = new Map(
          documents.map((document) => [document._id, deserialize(document.value)]),
        );

        return Object.fromEntries(
          ids
            .filter((id) => stored.has(`${type}-${id}`))
            .map((id) => {
              const value = stored.get(`${type}-${id}`);
              return [
                id,
                type === 'app-state-sync-key'
                  ? proto.Message.AppStateSyncKeyData.fromObject(value)
                  : value,
              ];
            }),
        );
      },
      async set(data) {
        const operations = [];

        for (const [type, entries] of Object.entries(data)) {
          for (const [id, value] of Object.entries(entries)) {
            const key = `${type}-${id}`;
            if (value === null) {
              operations.push(col.deleteOne({ _id: key }));
            } else {
              operations.push(
                col.replaceOne(
                  { _id: key },
                  { _id: key, value: serialize(value) },
                  { upsert: true },
                ),
              );
            }
          }
        }

        await Promise.all(operations);
      },
    },
  };

  const saveCreds = () =>
    col.replaceOne(
      { _id: 'creds' },
      { _id: 'creds', value: serialize(creds) },
      { upsert: true },
    );

  return { state, saveCreds };
}
>>>>>>> 44d641085cf5e4bfa310e8efc8c831a08fa822df
