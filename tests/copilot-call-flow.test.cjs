const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadTS, A } = require('./helpers/runtime.cjs');

test('Live greetings are idempotent; idle farewell waits for the current answer and closes afterward', async () => {
  let now = 100000;
  class Clock extends Date { static now() { return now; } }
  const providers = [], frames = [], intervals = [], timers = [];
  class WS {
    static OPEN = 1; readyState = 1; bufferedAmount = 0; sent = [];
    constructor() { providers.push(this); }
    send(data) { this.sent.push(JSON.parse(data)); }
    close() { this.readyState = 3; this.onclose?.(); }
    receive(data) { this.onmessage({data:JSON.stringify(data)}); }
  }
  const server = {
    COPILOT_TOKEN_COSTS: {voiceBlock30s:200},
    DEFAULT_COPILOT_ENTITLEMENTS: {monthlyVoiceSeconds:240,maxCallSeconds:120},
    inventory: async () => ({}),
    rpc: async () => ({remaining:210,tokenBalance:0}),
    failure: error => new Response(JSON.stringify({error:String(error)}))
  };
  const { attachSession } = loadTS('supabase/functions/boxbin-copilot-voice/index.ts', {
    '../_shared/copilot-server.ts':server,
    '../_shared/copilot-live.ts': {
      LiveTurnTools: class { sources=[]; searchSuggestions=[]; proposal=null; },
      liveSetup: () => ({model:'test'})
    }
  }, {
    Date:Clock, WebSocket:WS,
    setInterval:(fn,ms) => { intervals.push({fn,ms}); return intervals.length; }, clearInterval(){},
    setTimeout:(fn,ms) => { timers.push({fn,ms}); return timers.length; }, clearTimeout(){}
  });
  const client = {readyState:1,bufferedAmount:0,send:data => frames.push(typeof data === 'string' ? JSON.parse(data) : data),close(){this.readyState=3;this.onclose?.();}};
  attachSession(client,{actor:A,owner:A,db:{}},'test-key');
  await client.onmessage({data:JSON.stringify({type:'start',language:'en'})});
  const provider = providers[0]; provider.onopen();
  provider.receive({setupComplete:{}});
  const tick = () => new Promise(resolve => setImmediate(resolve));
  await tick();
  await client.onmessage({data:'{"type":"greet"}'});
  await client.onmessage({data:'{"type":"greet"}'});
  assert.equal(provider.sent.filter(frame => frame.clientContent?.turnComplete).length,1);
  provider.receive({serverContent:{outputTranscription:{text:'Hello!'},turnComplete:true}}); await tick();
  assert.match(frames.find(frame => frame.type === 'turn_complete').id,/^greet-/);
  provider.receive({serverContent:{inputTranscription:{text:'Find my drill'},outputTranscription:{text:'Searching.'}}}); await tick();
  now += 6000; intervals.find(t => t.ms === 500).fn();
  assert.equal(provider.sent.filter(frame => frame.realtimeInput?.text).length,0,'Do not end an active answer');
  provider.receive({serverContent:{turnComplete:true}}); await tick();
  now += 6000; intervals.find(t => t.ms === 500).fn();
  assert.equal(provider.sent.filter(frame => frame.realtimeInput?.text).length,1);
  provider.receive({serverContent:{outputTranscription:{text:'Goodbye!'},modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:'AAA='}}]},turnComplete:true}}); await tick();
  assert.match(frames.filter(frame => frame.type === 'turn_complete').at(-1).id,/^bye-/);
  assert.equal(client.readyState,1,'The farewell must finish before closing');
  timers.find(t => t.ms >= 800 && t.ms < 1000).fn();
  assert.equal(client.readyState,3);
  assert.equal(frames.at(-1).type,'ended');
});
