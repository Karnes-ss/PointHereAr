import messages from '../src/locales/cli.json' with {type: 'json'}

export function message(key, values = {}) {
  return messages[key].join('\n').replace(/\{(\w+)\}/g, (_, name) => values[name])
}

export function label(key) {
  return messages[key].join(' / ') + ': '
}
