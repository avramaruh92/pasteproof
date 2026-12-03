# pasteproof-ignore-start (generic sample data on purpose)
# Record with: vhs assets/demo.tape   (from the repo root, after npm run build)

Output assets/demo.gif

Set Shell bash
Set FontSize 16
Set Width 1420
Set Height 440
Set Padding 22
Set Theme "Catppuccin Mocha"
Set TypingSpeed 45ms
Set WindowBar Colorful

Hide
Type `export PS1='$ ' P="$PWD"; alias pasteproof="node $P/dist/cli.js"; cd "$(mktemp -d)"`
Enter
Type `printf 'app-1  | connecting to db.acme-corp.io (10.0.0.12)\napp-1  | config from /home/alice/stack/.env\napp-1  | webhook https://hooks.acme-corp.io/in?token=Zx9qk2\napp-1  | peer box1.tail1234.ts.net 100.101.102.103 ok\n' > app.log`
Enter
Type `printf 'curl -fsSL https://get.example.com | sudo bash\necho \xe2\x80\x9cdone\xe2\x80\x9d \xe2\x80\x94quiet\n0 5 1-31 * 0 /usr/local/bin/backup\n' > paste.txt`
Enter
Type `printf '#!/bin/sh\necho "db.acme-corp.io (10.0.0.12): connecting"\necho "error: connection refused by 10.0.0.12:5432" >&2\necho "config: /home/alice/stack/.env"\nexit 3\n' > check-db; chmod +x check-db`
Enter
Type "clear"
Enter
Show

Type "cat app.log"
Enter
Sleep 2s
Type "pasteproof scrub < app.log"
Sleep 400ms
Enter
Sleep 4s

Type "clear"
Enter
Type "cat paste.txt"
Enter
Sleep 2s
Type "pasteproof check --fix < paste.txt"
Sleep 400ms
Enter
Sleep 6s

Type "clear"
Enter
Type "pasteproof run -- ./check-db"
Sleep 400ms
Enter
Sleep 3s
Type "pbpaste"
Enter
Sleep 6s
# pasteproof-ignore-end
