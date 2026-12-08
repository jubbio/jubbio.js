async (page) => {
  const frame = target => target.locator('iframe[title="Jubbio cooperative"]').contentFrame()
  await page.goto('http://127.0.0.1:5030')
  await frame(page).getByRole('button',{name:'Oda oluştur',exact:true}).click()
  await frame(page).getByRole('button', { name: 'Oluştur', exact: true }).click()
  await frame(page).getByRole('button',{name:'Oyna',exact:true}).click()
  await frame(page).getByRole('button',{name:'Oyuna katıl',exact:true}).click()
  const position = async (target, color) => frame(target).locator('canvas').evaluate((canvas, color) => {
    const data = canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data
    let x = 0, y = 0, count = 0
    for (let i = 0; i < data.length; i+=4) {
      if (data[i] === color[0] && data[i+1] === color[1] && data[i+2] === color[2] && data[i+3] === 255) {
        const pixel = i/4; x += pixel%canvas.width; y += Math.floor(pixel/canvas.width); count++
      }
    }
    if (!count) throw new Error('Player is not rendered')
    return {x:x/count,y:y/count}
  }, color)
  const yellow=[241,206,85], blue=[137,199,237]
  await page.bringToFront()
  await frame(page).locator('canvas').click({position:{x:450,y:300}})
  await page.waitForTimeout(300)
  const before = await position(page,yellow)
  const other = await page.context().newPage()
  await other.goto('http://127.0.0.1:5031')
  await frame(other).getByRole('button',{name:'Oyna',exact:true}).click()
  await frame(other).getByRole('button',{name:'Oyuna katıl',exact:true}).click()
  await page.bringToFront()
  await frame(page).locator('canvas').click({position:{x:450,y:300}})
  await page.keyboard.down('d')
  await page.waitForTimeout(900)
  await page.keyboard.up('d')
  await page.waitForTimeout(300)
  const after = await position(page,yellow)
  if (after.x-before.x < 30) throw new Error('Authoritative movement did not reach the GUI')
  await other.bringToFront()
  await page.waitForTimeout(300)
  const remote = await position(other,blue)
  if (Math.abs(remote.x-after.x)>5 || Math.abs(remote.y-after.y)>5) throw new Error('Remote GUI is out of sync')
  for (const target of [page,other]) {
    if ((await frame(target).getByRole('alert').innerText()).trim()) throw new Error('Coop GUI command error')
  }
}
