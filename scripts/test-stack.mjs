// Dedicated disposable configuration; never use the application's Supabase root.
import {mkdirSync,existsSync,readFileSync,symlinkSync,writeFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {spawnSync} from 'node:child_process'
import {disposableFailureSummary} from './disposable-diagnostics.mjs'
import {fixtureSql} from './test-fixtures.mjs'
const action=process.argv[2]
if (!['start','reset','stop','credentials'].includes(action)) throw new Error('Expected start/reset/stop/credentials')
// `--acceptance` is a second disposable project on its own ports, so a release-candidate
// acceptance run never shares (or resets) the stack another session is testing against.
const acceptance=process.argv.includes('--acceptance')
const target=acceptance
 ?{project:'gradia-release-acceptance',root:'.local-tools/supabase-acceptance',credentials:'.local-tools/acceptance-db.json',api:'http://127.0.0.1:59631'}
 :{project:'gradia-isolated-tests',root:'.local-tools/supabase-test',credentials:'.local-tools/test-db.json',api:'http://127.0.0.1:56531'}
const root=resolve(target.root)
const source=readFileSync('tests/supabase/config.toml','utf8')
if (!source.includes('project_id = "gradia-isolated-tests"') || source.includes('env(')) throw new Error('Unsafe test config')
// Same reviewed config; only the project name and the 565xx port block change.
const config=acceptance?source.replace('project_id = "gradia-isolated-tests"',`project_id = "${target.project}"`).replace(/\b565(3\d)\b/g,'596$1').replace('inspector_port = 8283','inspector_port = 8296'):source
if (!config.includes(`project_id = "${target.project}"`)||(acceptance&&/\b565\d\d\b/.test(config))) throw new Error('Unsafe test config')
mkdirSync(`${root}/supabase`,{recursive:true})
if(existsSync(`${root}/supabase/.temp/project-ref`)) throw new Error('Remote links forbidden')
writeFileSync(`${root}/supabase/config.toml`,config)
if (!existsSync(`${root}/supabase/migrations`)) symlinkSync(resolve('supabase/migrations'),`${root}/supabase/migrations`,'dir')
// Acceptance needs Postgres, Auth, PostgREST and the gateway only.
const exclude=acceptance?['-x','studio,realtime,edge-runtime,imgproxy,postgres-meta,storage-api,mailpit,logflare,vector,supavisor']:[]
const args={start:['start',...exclude],reset:['db','reset','--local','--no-seed'],stop:['stop','--no-backup'],credentials:['status','-o','json']}[action]
// setup-cli selects GHCR in CI; preserve that non-secret registry choice.
const registry=process.env.SUPABASE_INTERNAL_IMAGE_REGISTRY==='ghcr.io'?{SUPABASE_INTERNAL_IMAGE_REGISTRY:'ghcr.io'}:{}
const result=spawnSync('supabase',['--workdir',root,...args],{encoding:'utf8',env:{...registry,PATH:process.env.PATH,HOME:process.env.HOME,DOCKER_HOST:'unix:///var/run/docker.sock'},maxBuffer:10*1024*1024})
// CLI startup/status can contain generated credentials. Never print raw output.
if(result.status!==0) {console.error('Disposable stack command failed; no credential-bearing output printed.',JSON.stringify(disposableFailureSummary(result)));process.exit(1)}
if(action==='credentials') {
 const data=JSON.parse(result.stdout)
 if(data.API_URL!==target.api||!data.ANON_KEY||!data.SERVICE_ROLE_KEY) throw new Error('Unexpected test endpoint')
 writeFileSync(target.credentials,JSON.stringify(data),{mode:0o600})
}
if(['start','reset'].includes(action)) {
 const fixture=spawnSync('docker',['exec','-i',`supabase_db_${target.project}`,'psql','-X','-v','ON_ERROR_STOP=1','-U','postgres','-d','postgres'],{input:fixtureSql(),encoding:'utf8',env:{PATH:process.env.PATH,DOCKER_HOST:'unix:///var/run/docker.sock'}})
 if(fixture.status!==0) throw new Error('Disposable failure fixture setup failed')
}
console.log(`Disposable stack ${action} completed`)
