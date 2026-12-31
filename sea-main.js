// アプリに入れる単体実行ファイル mado-server の入り口 (desktop/scripts/build-server.mjs)。
// アプリが起動したとき (合言葉 MADO_APP_TOKEN がある) はサーバー、ターミナルから呼ばれたときはコマンド mado (cli.js。SPEC 6.4)
'use strict';
if (require('node:sea').isSea() && !process.env.MADO_APP_TOKEN) require('./cli').main(process.argv.slice(2));
else require('./server');
