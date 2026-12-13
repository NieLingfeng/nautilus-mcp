// 用官方 @modelcontextprotocol/sdk 验证兼容性：
//   npm i @modelcontextprotocol/sdk
//   node examples/mcp-sdk-client.mjs
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const root = process.argv[2] ?? '/tmp/nautilus-sdk'
const bin = new URL('../bin/nautilus-mcp.js', import.meta.url).pathname
const transport = new StdioClientTransport({ command: process.execPath, args: [bin, '--root', root, '--db', root + '/nautilus.db'] })
const client = new Client({ name: 'sdk-e2e', version: '0.0.1' })
await client.connect(transport)
const { tools } = await client.listTools()
console.log('tools:', tools.length)
await client.callTool({ name: 'memory_save', arguments: { text: '官方 SDK 验证记忆', source: 'user' } })
const recall = await client.callTool({ name: 'memory_recall', arguments: { query: '官方 SDK' } })
console.log('recall:', JSON.parse(recall.content[0].text).count)
const context = await client.callTool({ name: 'memory_context', arguments: { query: 'SDK' } })
console.log('contextChars:', JSON.parse(context.content[0].text).chars)
const resources = await client.listResources()
console.log('resources:', resources.resources.length)
if (resources.resources.length > 0) {
  const read = await client.readResource({ uri: resources.resources[0].uri })
  console.log('resourceChars:', read.contents[0].text.length)
}
await client.close()
