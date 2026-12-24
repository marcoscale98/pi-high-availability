# Run through ./record.sh, which prepares the project, the Pi configuration and the mock providers.
Output demo.gif
Output demo.mp4

Set Shell bash
Set FontFamily "JetBrains Mono, Noto Color Emoji"
Set FontSize 20
Set Width 1280
Set Height 800
Set Padding 24
Set Theme "Catppuccin Mocha"
Set WindowBar Colorful
Set BorderRadius 12
Set Framerate 24
Set TypingSpeed 45ms

Hide
Type "cd $DEMO_DIR/shop && clear && $DEMO_PI"
Enter
Sleep 6s
Show

# 1. Opus runs out of quota halfway through a task, GPT finishes it.
Sleep 700ms
Type "The cart total is wrong, fix it"
Sleep 400ms
Enter
Sleep 9s

# 2. Manage the routes: mirror one, then swap a fallback.
Type "/ha-route"
Sleep 300ms
Enter
Sleep 1800ms
Down
Sleep 500ms
Right
Sleep 350ms
Right
Sleep 900ms
Space
Sleep 2s
Down
Sleep 500ms
Left
Sleep 350ms
Left
Sleep 900ms
Enter
Sleep 900ms
Type "6.1-terra"
Sleep 900ms
Enter
Sleep 3500ms
