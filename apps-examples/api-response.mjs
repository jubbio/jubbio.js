export async function readAPIResponse(response, method, endpoint) {
  const text = await response.text()
  let result
  try { result = JSON.parse(text) }
  catch { throw new Error(`${method} ${endpoint.split('?')[0]}: ${text.trim() ? 'JSON olmayan' : 'boş'} servis yanıtı (HTTP ${response.status}). Gateway yönlendirmesini ve app-service durumunu kontrol edin.`) }
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw Error(`${method} ${endpoint.split('?')[0]}: geçersiz servis yanıtı (HTTP ${response.status}).`)
  if (!response.ok || result.success === false) throw Error(`${method} ${endpoint.split('?')[0]}: ${result.code || 'REQUEST_FAILED'} (HTTP ${response.status})`)
  return result.data ?? result
}
