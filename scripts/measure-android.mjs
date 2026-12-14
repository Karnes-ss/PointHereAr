// Read-only, whole-device measurements. Run on battery over wireless ADB.
import {execFileSync} from 'node:child_process'
import {setTimeout as sleep} from 'node:timers/promises'

export function batterySample(output, elapsedSeconds) {
  const fields = new Map()
  for (const line of output.split('\n')) {
    const match = line.trim().match(/^([^:]+):\s*(.+)$/)
    if (match) fields.set(match[1].trim().toLowerCase(), match[2].trim())
  }
  if (/updates stopped/i.test(output) || fields.get('status') !== '3' ||
      [...fields].some(([key, value]) => key.endsWith(' powered') && value === 'true')) {
    throw new Error('请断开充电，确认电池正常放电、未模拟电池状态，并使用无线 ADB')
  }
  const temp = Number(fields.get('temperature')), charge = Number(fields.get('charge counter'))
  if (!Number.isFinite(temp) || !(charge > 0 && Number.isSafeInteger(charge))) {
    throw new Error('设备未提供有效的温度或剩余电荷计数，无法量化此次测试')
  }
  return {elapsedSeconds, batteryC: temp / 10, chargeUah: charge}
}

export function summarize(samples) {
  const first = samples[0], last = samples.at(-1)
  const used = first.chargeUah - last.chargeUah
  return {
    durationSeconds: last.elapsedSeconds,
    peakRiseC: Number((Math.max(...samples.map(s => s.batteryC)) - first.batteryC).toFixed(1)),
    dischargedMah: used > 0 ? used / 1000 : null,
    samples,
  }
}

if (import.meta.main) {
  const [serial, duration = '900'] = process.argv.slice(2)
  const seconds = Number(duration)
  if (!serial || !Number.isInteger(seconds) || seconds < 30 || seconds > 86400) {
    throw new Error('用法：node scripts/measure-android.mjs <无线 ADB 设备号> [秒数，默认 900]')
  }
  const read = (...args) => execFileSync('adb', ['-s', serial, 'shell', ...args],
    {encoding: 'utf8', timeout: 10000, windowsHide: true}).trim()
  if (serial.startsWith('emulator-') || read('getprop', 'ro.kernel.qemu') === '1' ||
      read('getprop', 'ro.boot.qemu') === '1') throw new Error('模拟器不能用于测量真机温升和耗电')
  const samples = []
  const start = performance.now()
  for (;;) {
    const data = read('dumpsys', 'battery')
    const elapsed = performance.now() - start
    samples.push(batterySample(data, Math.round(elapsed / 1000)))
    if (elapsed >= seconds * 1000) break
    await sleep(Math.min(30000, seconds * 1000 - elapsed))
  }
  console.log(JSON.stringify(summarize(samples), null, 2))
}
