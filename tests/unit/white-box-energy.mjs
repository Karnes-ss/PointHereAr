import test from 'node:test'
import assert from 'node:assert/strict'
import {batterySample, summarize} from '../../scripts/measure-android.mjs'

test('battery readings use tenths of degrees and microampere-hours, no estimate from a stuck counter', () => {
  const sample = (temp, charge, seconds) => batterySample(
    '  USB powered: false\r\n  status: 3\r\n  temperature: ' + temp + '\r\n  Charge counter: ' + charge, seconds)
  const samples = [sample(281, 3210000, 0), sample(312, 3200000, 30), sample(310, 3199500, 60)]
  assert.deepEqual(summarize(samples), {durationSeconds: 60, peakRiseC: 3.1, dischargedMah: 10.5, samples})
  assert.equal(summarize([samples[0], samples[0]]).dischargedMah, null)
})

test('reject charging, simulated battery readings and absent measurements', () => {
  const valid = 'temperature: 283\nCharge counter: 2000000\nstatus: 3\n'
  for (const data of ['status: 3', valid + 'Wireless powered: true', valid + 'status: 2',
    valid + 'UPDATES STOPPED', valid + 'Charge counter: 0']) assert.throws(() => batterySample(data, 0))
})
