async (page) => {
  await page.goto('http://127.0.0.1:5030')
  const frame = page.locator('iframe[title="Jubbio alarm"]').contentFrame()
  const title = `GUI closed alarm ${Date.now()}`
  const due = new Date(Math.ceil((Date.now() + 15000) / 60000) * 60000)
  const localDate = new Date(due.getTime() - due.getTimezoneOffset() * 60000).toISOString().slice(0,16)
  await frame.getByRole('textbox', {name:'Alarm başlığı', exact:true}).fill(title)
  await frame.getByRole('textbox', {name:'Alarm zamanı', exact:true}).fill(localDate)
  await frame.getByRole('button', {name:'Alarm kur', exact:true}).click()
  await frame.getByText(title, {exact:false}).waitFor()
  if ((await frame.getByRole('alert').innerText()).trim()) throw new Error('Alarm GUI error')
  await page.goto('about:blank')
  const deadline = due.getTime()+15000
  let delivered = null
  while (Date.now() < deadline) {
    const response = await page.request.get('http://127.0.0.1:5090/test/notifications', {headers:{'X-Test-Key':'local-fixture-only'}})
    delivered = (await response.json()).find(notification => notification.title === title)
    if (delivered) break
    await page.waitForTimeout(1000)
  }
  if (!delivered || delivered.user_id !== '4') throw new Error('Closed GUI alarm was not delivered to its owner')
  await page.goto('http://127.0.0.1:5030')
  await frame.getByText(`${title}`, {exact:false}).waitFor()
  if (!(await frame.getByText(title, {exact:false}).innerText()).includes('completed')) throw new Error('Alarm completion did not persist')
}
