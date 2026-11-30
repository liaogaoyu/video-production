const fs = require('node:fs');
const path = require('node:path');
const {spawn,execFileSync} = require('node:child_process');
const {readEnrollment} = require('../mac-setup.cjs');
const {setTimeout:delay} = require('node:timers/promises');
const net = require('node:net');

const dir = path.join(process.env.LOCALAPPDATA,'StoryDock','DoubaoWorker');
const key = path.join(dir,'device-key');
const enrollment = path.join(dir,'device.json');
const configPath = path.join(dir,'worker.json');
const stop = path.join(dir,'pause');
const sshTool = name => path.join(process.env.SystemRoot,'System32','OpenSSH',name+'.exe');
async function run() {
  const [command,file] = process.argv.slice(2);
  if(command==='key') {
    if(!fs.existsSync(key)) execFileSync(sshTool('ssh-keygen'),['-q','-t','ed25519','-N','','-f',key],{windowsHide:true});
    console.log(fs.readFileSync(key+'.pub','utf8').trim());
    return;
  }
  if(command==='import') {
    const incoming = readEnrollment(file);
    if(fs.existsSync(enrollment) && readEnrollment(enrollment).deviceId!==incoming.deviceId)
      throw Error('已有其他设备身份，请先核对设备登记');
    fs.writeFileSync(enrollment+'.new',JSON.stringify(incoming));
    fs.renameSync(enrollment+'.new',enrollment);
    console.log('设备配置已导入');
    return;
  }
  const setup = readEnrollment(enrollment);
  const probe = net.createServer();
  await new Promise((resolve,reject)=>probe.once('error',reject).listen(0,'127.0.0.1',resolve));
  const port = probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  const known = path.join(dir,'known_hosts');
  fs.writeFileSync(known,setup.ssh.host+' '+setup.ssh.hostKey+'\n');
  const serverUrl = 'http://127.0.0.1:'+port;
  const child = spawn(sshTool('ssh'),['-F','NUL','-NT','-i',key,'-o','BatchMode=yes','-o','IdentitiesOnly=yes','-o','StrictHostKeyChecking=yes','-o','UserKnownHostsFile="'+known.replaceAll('\\','/')+'"','-o','ExitOnForwardFailure=yes','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=2','-L','127.0.0.1:'+port+':127.0.0.1:18456',setup.ssh.user+'@'+setup.ssh.host],{stdio:'inherit',windowsHide:true});
  process.on('exit',()=>child.kill());
  child.once('error',e=>{console.error(e.message);process.exit(1)});
  let ended=false;
  child.once('exit',()=>{ended=true});
  const previous = fs.existsSync(configPath)?JSON.parse(fs.readFileSync(configPath)):null;
  const statePath = path.join(dir,'state','state.json');
  const state = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath)) : {};
  const active = state.taskId && !['uploaded','failed','cancelled'].includes(state.stage);
  const config = { ...setup,accounts:active ? previous?.accounts || setup.accounts : [],accountMappings:setup.accounts,autoDiscoverAccounts:true,serverUrl,stateDirectory:'state' };
  delete config.ssh;
  fs.writeFileSync(configPath,JSON.stringify(config));
  process.argv=[process.execPath,require.resolve('../main.cjs'),configPath,'--submit','--watch'];
  const worker=require('../main.cjs');
  try {
    while(!fs.existsSync(stop)) {
      if(ended) throw Error('SSH 隧道已退出，请检查公钥登记和网络');
      try {await worker.main()} catch(error){console.error(error.message)}
      for(let i=0;i<10 && !ended && !fs.existsSync(stop);i++) await delay(1000);
    }
  } finally {child.kill()}
}
run().catch(e=>{console.error(e.message);process.exitCode=1});
