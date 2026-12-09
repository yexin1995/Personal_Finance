// Isolated browser acceptance fixture. Never opens the personal ledger.
const path=require('node:path');const fs=require('node:fs');
const {createServer,listen}=require('../app/src/server');
const dataRoot=path.resolve(__dirname,'../app/tmp/assets-browser-test');
fs.mkdirSync(dataRoot,{recursive:true});
const server=createServer({dataRoot});
listen(server,'127.0.0.1',4187).then(()=>console.log('Isolated asset test: http://127.0.0.1:4187/#/assets'));
process.on('SIGINT',()=>server.close(()=>process.exit()));
