# macOS's /etc/zshrc keeps 1000 lines and writes them only when a shell exits, so a long-lived pane (the
# agents' "human" pane ran for days) loses everything if it dies, and other shells never see its commands.
# Write each command as it runs, with its start time and duration, and keep far more of them.
HISTSIZE=100000
SAVEHIST=100000
setopt INC_APPEND_HISTORY   # append each line when it's entered, not at exit
setopt EXTENDED_HISTORY     # ": <start>:<duration>;" before each line
setopt HIST_IGNORE_SPACE    # a line starting with a space stays out, for the rare one-off with a secret in it
setopt HIST_REDUCE_BLANKS
