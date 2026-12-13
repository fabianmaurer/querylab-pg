import {test,expect} from 'vitest'
import {spawnSync} from 'node:child_process'
test('doctor reports local capacity or recovery instructions',()=>{let p=spawnSync(process.execPath,['dist/cli.js','doctor'],{encoding:'utf8'});expect(p.stdout+p.stderr).toMatch(/imageReady|Docker|Requires/)},30000)
