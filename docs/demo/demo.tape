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
Set Framerate 25
Set TypingSpeed 45ms

Hide
Type "cd $DEMO_DIR/shop && clear && $DEMO_PI"
Enter
Sleep 6s
Show

# 1. Opus runs out of quota halfway through a task, GPT finishes it.
Sleep 700ms
Type "The cart total is wrong, fix it"
Sleep 2s
Enter
Sleep 9s

# 2. Manage the routes: mirror one, then swap a fallback.
Type "/ha"
Sleep 2s
Enter
Sleep 2s
Down
Sleep 2s
Right
Sleep 2s
Right
Sleep 2s
Space
Sleep 2s
Down
Sleep 2s
Left
Sleep 2s
Left
Sleep 2s
Enter
Sleep 2s
Type "6.1-terra"
Sleep 2s
Enter
Sleep 4s
