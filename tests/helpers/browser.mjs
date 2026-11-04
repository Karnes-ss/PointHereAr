import {chromium} from 'playwright'

export function launchBrowser(options = {}) {
  return chromium.launch({
    ...options,
    ...(process.env.PW_EXECUTABLE ? {executablePath: process.env.PW_EXECUTABLE} : {}),
  })
}
