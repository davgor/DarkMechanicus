function desktopActions(evaluate) {
  async function until(expression) {
    const end = Date.now() + 10000
    while (Date.now() < end) {
      if (await evaluate(expression)) return
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    throw new Error('Desktop did not reach ' + expression + '\n' + await evaluate('document.body.innerText'))
  }
  const find = (selector, label) => `Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(el => el.textContent.trim() === ${JSON.stringify(label)})`
  async function click(selector, label, ready = 'true') {
    const element = find(selector, label)
    await until(`Boolean(${element}) && !(${element}).disabled && (${ready})`)
    await evaluate(`(${element}).click()`)
  }
  // This fresh fixture owns no chat. A cold mutex probe can still read held after the window opens.
  const acceptDefaults = () => click('button', 'Accept defaults', `window.dm.agentChat.desktopElsewhere().then(result => {
    if (!result.ok) throw new Error(result.error.message)
    return result.data === false
  })`)
  return { until, click, acceptDefaults }
}

module.exports = { desktopActions }
