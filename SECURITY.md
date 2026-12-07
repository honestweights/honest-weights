# Security

This project asks people to run code on their own computers, so problems here matter. Please report them.

## Reporting a problem

Use GitHub's private reporting: on the repository page, open the **Security** tab and choose **Report a vulnerability**. That reaches the maintainer without making the problem public.

If that option is not available to you, open an issue that says only that you have a security report and how to reach you. Do not put the details in a public issue.

You should get an acknowledgement within a week. This is a one-person project, so fixes take as long as they take, but you will be told what is happening.

## What the software does on your machine

So that you can judge what is and is not a problem:

- **The measuring page and the donate page** run in a browser tab. They download a model's weights from Hugging Face and a model library from a public content network, run the model on your graphics chip or processor, and can do nothing a web page cannot do. Closing the tab stops everything.
- **The native donor app** (`native/`) is a Node program you start yourself. It downloads one model file, checks it against a checksum in the catalogue, runs it, and talks to the one coordinator address you gave it. It keeps the model file and an account key in `~/.gpu-swarm`. It does not run code sent by the coordinator: tasks are text and numbers.
- **The coordinator** is a server someone chooses to run. It stores account records and job results as plain files.

## What counts

- A way for a coordinator or another node to make a donor's machine do anything other than run the model on the text it was sent.
- A way to read another account's key, spend its credits, or read an unlisted job in a private pool.
- A way to have wrong answers accepted that the checking should have caught, beyond the limits stated in docs/technical.md.
- A way to get text or markup from a submission onto a public page without it being shown as plain text.
- Anything in the submission or ledger scripts that lets an issue write outside `results/`.

## What is already known

The "Limits you should know about" section of docs/technical.md lists the weaknesses that are understood and accepted for now, including that nodes which agree on a lie are only caught while a trusted node is checking, and that anyone who runs a task can read its text. Those are not news, though better ideas for closing them are welcome.

## Supported versions

Only the latest commit on `main`. There are no releases yet.
