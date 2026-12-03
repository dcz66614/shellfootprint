#!/bin/bash
# T013-FIX-08 CLI repro: run each command through the real launcher, cwd /tmp/ws
cd ~/workspace/projects/P036-shellfootprint-t013-fix08 || exit 1
run() { echo "### $1"; npm run cli --silent -- analyze --shell bash --command "$1" --cwd /tmp/ws --format json 2>/dev/null | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{const r=JSON.parse(s);console.log('status='+r.status);console.log('effects='+JSON.stringify(r.effects.map(e=>[e.kind,e.ruleId,e.target,e.targetKind,e.scope,e.certainty])));console.log('unknowns='+JSON.stringify(r.unknowns.map(u=>[u.reasonCode,u.sourceSpan])));console.log('limitations='+JSON.stringify((r.limitations||[]).filter(l=>l.includes('F-09'))));}catch(e){console.log('RAW:'+s.slice(0,400))}})"; }
for c in 'cat ..' 'cat ../..' 'cat ./..' 'cat ../x/..' 'head ..' 'grep foo ..' 'grep -f .. foo.txt' 'cat < ..' 'cat ./dir/..' 'cat x/..' 'cat a/b/../..' 'cat ../x' 'cat ..//x' 'rm -rf ..' 'cat > ..' 'sort ..'; do run "$c"; done
