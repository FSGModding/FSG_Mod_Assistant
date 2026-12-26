# FSG Mod Assistant

[![License: ISC](https://img.shields.io/github/license/FSGModding/FSG_Mod_Assistant?color=%231182c3)](https://opensource.org/licenses/ISC) ![GitHub top language](https://img.shields.io/github/languages/top/FSGModding/FSG_Mod_Assistant) [![GitHub release (latest by date)](https://img.shields.io/github/v/release/FSGModding/FSG_Mod_Assistant)](https://github.com/FSGModding/FSG_Mod_Assistant/releases/latest) ![GitHub Release Date](https://img.shields.io/github/release-date/FSGModding/FSG_Mod_Assistant?color=%20fedcba) [![Crowdin](https://badges.crowdin.net/fsg-mod-assistant/localized.svg)](https://crowdin.com/project/fsg-mod-assistant) [![Node.js CI](https://img.shields.io/github/actions/workflow/status/FSGModding/FSG_Mod_Assistant/test.yml?logo=github&label=tests)](https://github.com/FSGModding/FSG_Mod_Assistant/actions/workflows/test.yml) [![GitHub issues](https://img.shields.io/github/issues/FSGModding/FSG_Mod_Assistant)](https://github.com/FSGModding/FSG_Mod_Assistant/issues)

___This is a mod folder switcher with extra tools___

- Check mods to ensure that they (probably) work in game
- Check a collection against a save game to see what is used and what is not
- Resolve version differences of mods between collections

__NOTE:__ This runs under Windows 10/11 and Linux (via AppImage) - If you are still using Windows 7/8/8.1, you really should fix that, but in the meantime, you can run the last version that was supported, [v2.1.4](https://github.com/FSGModding/FSG_Mod_Assistant/releases/tag/v2.1.4)

[Full Documentation Site](https://fsgmodding.github.io/FSG_Mod_Assistant/)

## What this does

At it's core functionality, this is a file manager, and it has the ability to edit FS22's `gameSettings.xml` file to set one of your mod collections as the mod location the game reads.

## At A Glance

![main window](docs/img340/main-screen.png)

## What is a Broken Mod?

- If a mod file is named incorrectly and won't load in the game.
  - Suggest it might be a copy if the name looks like a copy
  - Suggest you extract it if it looks like a collection of mods

- If a mod is not properly zipped.
  - Suggest that you zip it up
  - Suggest you move the contents of the folder if it looks like a mod pack
  - Suggest you remove the folder if it looks like garbage

- If a mod is not intended for FS22 (e.g. FS19 & FS17 mods)
  - Warn that you can't use it with this version

- If a file exists that is not a mod at all
  - Suggest you remove the file

## Usage

Download the build for your platform from the [Releases](https://github.com//FSGModding/FSG_Mod_Assistant/releases) page, then see [Windows Installation](#windows-installation) or [Linux Installation](#linux-installation) below for step-by-step first-run setup.

### Download options

Builds are available for the following:

[Latest Release](https://github.com/FSGModding/FSG_Mod_Assistant/releases/latest)

- __win x64 Installer__ : with auto updating
- __win x64 Portable__ : no need to install, but no auto updating
- __linux x64 AppImage__ : portable, no install needed - see [Linux Installation](#linux-installation)

### Windows Installation

1. Download the build you want from the [Releases](https://github.com/FSGModding/FSG_Mod_Assistant/releases/latest) page - either the __Installer__ or the __Portable__ build (see [Download options](#download-options) above).
2. __Installer:__ run the downloaded `...Setup.exe` file. It installs with a single click and launches automatically once it's done. From then on, the app checks for updates itself and installs them automatically - no manual steps needed.
3. __Portable:__ just run the downloaded `.exe` directly - there's no install step at all. It does __not__ auto-update, so check the [Releases](https://github.com/FSGModding/FSG_Mod_Assistant/releases/latest) page yourself for newer versions.

### Install Video

[![Install Video](https://img.youtube.com/vi/elzFhp2EBEs/0.jpg)](https://youtu.be/elzFhp2EBEs)

### Linux Installation

The Linux build ships as a single `.AppImage` file - there's no installer and no package manager involved.

1. __Download__ `FSModAssistant-<version>.AppImage` from the [Releases](https://github.com/FSGModding/FSG_Mod_Assistant/releases/latest) page.

2. __Make it executable.__ Linux doesn't let a freshly-downloaded file run as a program by default - this command grants it permission to execute. Copy and run it exactly as-is (just swap in the version number from the file you downloaded):

   ```
   chmod +x FSModAssistant-<version>.AppImage
   ```

3. __Run it.__ The leading `./` tells your shell "run the file sitting right here," rather than searching your system `PATH` for a program with that name - it's required for running a local file this way:

   ```
   ./FSModAssistant-<version>.AppImage
   ```

> [!NOTE]
> AppImages mount themselves at runtime using FUSE. Most modern distros ship it already; if you see an error like `AppImages require FUSE to run`, install it for your distro below, then try running the file again.

__Ubuntu 22.04+, Debian 12+ and derivatives__ - copy and run this, then try launching the AppImage again:

```
sudo apt install libfuse2
```

> [!NOTE]
> On Ubuntu 24.04 and newer this package was renamed to `libfuse2t64` - `apt install libfuse2` still works and resolves to it automatically, so the command above is correct either way.

__Fedora__ - copy and run this, then try launching the AppImage again:

```
sudo dnf install fuse-libs
```

__Arch Linux and derivatives (Manjaro, EndeavourOS, etc.)__ - copy and run this, then try launching the AppImage again:

```
sudo pacman -S fuse2
```

__Desktop integration (optional)__

For a more "installed app" feel - a menu entry, icon and file association - install [AppImageLauncher](https://github.com/TheAssassin/AppImageLauncher) from your distro's package manager or its [releases page](https://github.com/TheAssassin/AppImageLauncher/releases). It offers to integrate the AppImage into your system the first time you run it.

### Updating

Either download the new version and install over top, or, the program will self-update itself every time you start it (downloads silently, installs on demand or at exit)

## Translations and Localizations

Some effort has been made to produce a version of Mod Assistant in your preferred language, but as the creators only speak english, we need help on this.  We accept we have an active [CrowdIn](https://crowdin.com/project/fsg-mod-assistant) project
