/** Entry point of the session reader thread (`sessionSamplesLane.ts`): reads one session per message and answers its samples. */
import { parentPort } from 'node:worker_threads'
import { toErrorShape } from '../../core/errors'
import { readSessionSamples, type SessionRead } from './sessionSamples'
import type { SessionReadReply } from './sessionSamplesLane'

const port = parentPort
if (port === null) throw new Error('The session reader runs only as a worker thread.')

port.on('message', ({ id, session }: { id: number; session: SessionRead }) => {
  let reply: SessionReadReply
  try {
    reply = { id, ok: true, samples: readSessionSamples(session) }
  } catch (error) {
    reply = { id, ok: false, error: toErrorShape(error) }
  }
  port.postMessage(reply)
})
