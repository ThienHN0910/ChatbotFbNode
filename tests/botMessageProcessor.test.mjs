import assert from 'node:assert/strict';
import test from 'node:test';
import { BotMessageProcessor } from '../dist/services/botMessageProcessor.js';

test('responds to the user command and ignores the Page echo of the help text', async () => {
  const pageId = '67890';
  const userId = '12345';
  const helpText = '/about - Bot information\n/h - Help';
  const sends = [];
  const dispatched = [];
  const processor = new BotMessageProcessor(
    { isConfigured: false },
    { sendTextMessage: async (recipient, text) => { sends.push({ recipient, text }); } },
    {},
    {
      dispatch: async (command, _args, context) => {
        dispatched.push(command);
        await context.send(helpText);
      }
    },
    { facebook: { pageId }, bot: {}, openWeather: {} }
  );

  await processor.process({
    entry: [{
      id: pageId,
      messaging: [
        { sender: { id: userId }, recipient: { id: pageId }, message: { mid: 'user-message', text: '/h' } },
        { sender: { id: pageId }, recipient: { id: userId }, message: { mid: 'echo', text: helpText, is_echo: true } },
        { sender: { id: pageId }, recipient: { id: userId }, message: { mid: 'page-message', text: helpText } }
      ]
    }]
  });

  assert.deepEqual(dispatched, ['h']);
  assert.deepEqual(sends, [{ recipient: userId, text: helpText }]);
});
