// Checks how classify() treats FunctionGraph responses. Usage: node scripts/test-inference.mjs
// Loaded through Vite so import.meta.env and extensionless imports resolve as in the build.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

process.env.VITE_HUAWEI_FG_URL = 'https://fg.invalid/triage'
const server = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error' })

try {
  const { classify } = await server.ssrLoadModule('/src/lib/inference.js')
  const { getPlaybook } = await server.ssrLoadModule('/src/lib/playbooks.js')

  const sample = { ts: 1, temp: 62, voltage: 13.8, load: 18.5, latency: 18, loss: 0, rtus: 12 }
  const remote = {
    engine: 'functiongraph',
    fault_class: 'network',
    confidence: 0.9,
    scores: { latency: 1, loss: 1, rtus: 0, temp: 0, voltage: 0, load: 0 },
    contributing: ['latency', 'loss'],
    summary: 'remote summary',
    playbook: { layer: 'physical', steps: ['open the breaker'], cli: ['reset saved-configuration'] },
  }
  const respond = async (body) => {
    globalThis.fetch = async () => ({ ok: true, json: async () => body })
    return classify(sample, [sample])
  }

  const ok = await respond(remote)
  assert.equal(ok.engine, 'functiongraph', 'valid response is used')
  assert.deepEqual(ok.playbook, getPlaybook('network'), 'remote playbook and CLI are ignored')

  const bare = await respond({ ...remote, playbook: undefined })
  assert.equal(bare.engine, 'functiongraph', 'a response without a playbook is accepted')
  assert.deepEqual(bare.playbook, getPlaybook('network'))

  const all = ['latency', 'loss', 'rtus', 'temp', 'voltage', 'load']
  assert.equal((await respond({ ...remote, contributing: all })).engine, 'functiongraph', 'all six metrics are known')

  for (const contributing of ['latency', ['bogus'], ['freshness'], ['toString'], [{}], [null]]) {
    const res = await respond({ ...remote, contributing })
    assert.equal(res.engine, 'local', `contributing ${JSON.stringify(contributing)} is rejected`)
  }
  // The triage panel calls scores[k].toFixed() for every contributing metric.
  for (const scores of [undefined, null, 'high', [], {}, { latency: 1 }, { latency: 1, loss: '1' }, { latency: 1, loss: null }]) {
    const res = await respond({ ...remote, scores })
    assert.equal(res.engine, 'local', `scores ${JSON.stringify(scores)} is rejected`)
  }
  const quiet = await respond({ ...remote, fault_class: 'normal', contributing: [], scores: undefined })
  assert.equal(quiet.engine, 'local', 'scores is required even with nothing contributing')
  console.log('inference tests passed')
} finally {
  await server.close()
}
