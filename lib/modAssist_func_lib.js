/*  _______           __ _______               __         __   
   |   |   |.-----.--|  |   _   |.-----.-----.|__|.-----.|  |_ 
   |       ||  _  |  _  |       ||__ --|__ --||  ||__ --||   _|
   |__|_|__||_____|_____|___|___||_____|_____||__||_____||____|
   (c) 2022-present FSG Modding.  MIT License. */
// MARK: MA Func Lib

const { app, dialog, net, shell, clipboard } = require('electron')
const { autoUpdater } = require('electron-updater')
const { inputBinds, saveFileChecker, saveGameManager } = require('./modCheckLib.js')

const path         = require('node:path')
const fs           = require('node:fs')
const fsPromise    = require('node:fs').promises
const fxml         = require('fast-xml-parser')
const unzip        = require('unzip-stream')
const makeZip      = require('archiver')
const { serveIPC } = require('./modUtilLib.js')

const crashLog  = path.join(app.getPath('userData'), 'crash.log')

// MARK: GENERAL
const general = {
	getPackPathAsar   : (...parts) => app.isPackaged ?
		path.join(process.resourcesPath, 'app.asar', ...parts) :
		path.join(app.getAppPath(), ...parts),
	getPackPathRender : (...parts) => general.getPackPathAsar('renderer', ...parts),
	getPackPathRoot   : (...parts) => {
		const testPath = app.isPackaged ?
			path.join(process.resourcesPath, '..', ...parts) :
			path.join(app.getAppPath(), ...parts)
		return fs.existsSync(testPath) ? testPath : null
	},

	doBootLog : () => {
		const thisLog = serveIPC.log.group('app-startup')
		thisLog.info(`FSG ModAssist       : v${app.getVersion()}`)
		thisLog.info(` - Node.js Version  : v${process.versions.node}`)
		thisLog.info(` - Electron Version : v${process.versions.electron}`)
		thisLog.info(` - Chrome Version   : v${process.versions.chrome}`)
	},
	doChangelog     : () => {
		if ( serveIPC.storeSet.get('rel_notes') !== app.getVersion() ) {
			serveIPC.storeSet.set('rel_notes', app.getVersion() )
			serveIPC.log.info('app-startup', 'New version detected, showing changelog')
			if ( !serveIPC.isFirstRun ) {
				serveIPC.windowLib.createNamedWindow('change')
			}
		}
	},
	doModCacheCheck : () => {
		const thisLog = serveIPC.log.group('mod-cache')
		const [appVerMajor, appVerMinor] = serveIPC.storeSet.get('cache_version').split('.').map((x) => parseInt(x))
		const updateMajor  = 3
		const updateMinor  = 1
		const scriptMinor  = 5
		let updateRequired = false
		let scriptRequired = false

		if ( appVerMajor < updateMajor ) { updateRequired = true; scriptRequired = true }
		else if ( appVerMajor === updateMajor && appVerMinor < updateMinor ) { updateRequired = true }
		else if ( appVerMajor === updateMajor && appVerMinor < scriptMinor ) { scriptRequired = true }

		if ( scriptRequired && !updateRequired ) {
			thisLog.warning('Invalidating script mods.')
			let scriptModCount = 0
			for ( const thisUUID of serveIPC.storeCache.keys ) {
				const thisMod = serveIPC.storeCache.getMod(thisUUID)
				if ( thisMod.modDesc.scriptFiles !== 0 ) {
					scriptModCount++
					serveIPC.storeCache.remMod(thisUUID)
				}
			}
			thisLog.notice('Invalidated script mods', scriptModCount)
		}

		if ( updateRequired ) {
			thisLog.warning('Invalid Mod Cache (old), resetting.')
			serveIPC.storeCache.clearAll()
			thisLog.notice('Mod Cache Cleared')
		} else {
			thisLog.debug('Mod Cache Version Good')
		}

		if ( serveIPC.storeSet.get('cache_version') !== app.getVersion() ) {
			thisLog.notice('Version Changed, Mod Detail Cache Cleared')
			serveIPC.storeCacheDetail.clear()
		}

		serveIPC.storeSet.set('wins.mini.h', 50)
		serveIPC.storeSet.set('cache_version', app.getVersion())

		// Expire old details (1 week)
		const detailCache = serveIPC.storeCacheDetail.store
		const oneWeek     = Date.now() - ( 1000 * 60 * 60 * 24 * 7)
		let   deleteCount = 0

		for ( const uuidKey in detailCache ) {
			if ( Date.parse(detailCache[uuidKey].date) < oneWeek ) {
				deleteCount++
				delete detailCache[uuidKey]
			}
		}
		thisLog.debug('Expired Detail Cache Entries', deleteCount)
		serveIPC.storeCacheDetail.store = detailCache
	},
	doModHub : (mhID) => `https://www.farming-simulator.com/mod.php?mod_id=${mhID}`,

	handleUnhandled : (type, err, origin) => {
		const rightNow = new Date()
		fs.appendFileSync(
			crashLog,
			`\n>>> ${type} Timestamp : ${rightNow.toISOString()}\n>>> Caught ${type}: ${err}\n>>> Origin: ${origin}\n\n${err.stack}\n\n---\n\n`
		)
		if ( !err.message.startsWith('net::ERR_') ) {
			if ( app.isReady() ) {
				dialog.showMessageBoxSync(null, {
					message : `Caught ${type}: ${err}\n\nOrigin: ${origin}\n\n${err.stack}\n\n\nCan't Continue, exiting now!\n\nTo send file, please see ${crashLog}`,
					title   : `Uncaught ${type} - Quitting`,
					type    : 'error',
				})
				app.quit()
			} else {
				app.exit()
			}
		} else {
			serveIPC.log.debug(`net-error-${type}`, 'Network error', err)
		}
	},

	toggleFolderDirty : (newValue = true) => {
		serveIPC.isFoldersDirty = newValue
		serveIPC.windowLib.sendToValidWindow('main', 'status:all')
	},

	initUpdater : () => {
		const updateLog    = serveIPC.log.group('auto-update')
		autoUpdater.logger = updateLog
		autoUpdater.on('update-checking-for-update', () => { updateLog.debug('Checking for update') })
		autoUpdater.on('update-available',           () => { updateLog.info('Update Available') })
		autoUpdater.on('update-not-available',       () => { updateLog.debug('No Update Available') })

		autoUpdater.on('error', (message) => { updateLog.warning('Updater Failed', message) })

		autoUpdater.on('update-downloaded', () => {
			clearInterval(serveIPC.interval.update)
			updateLog.info('Update Downloaded and Ready')
			serveIPC.modCollect.updateIsReady = true
			serveIPC.refFunc.processModFolders()

			const bubbleOpts = {
				icon    : serveIPC.icon.tray,
				title   : serveIPC.__('app_name'),
				content : serveIPC.__('update_ready__title'),
			}

			if ( serveIPC.windowLib.tray && !serveIPC.windowLib.tray.isDestroyed() ) {
				serveIPC.windowLib.tray.displayBalloon(bubbleOpts)
			}
		})

		autoUpdater.checkForUpdatesAndNotify().catch((err) => updateLog.warning('Updater Issue', err))

		serveIPC.interval.update = setInterval(() => {
			autoUpdater.checkForUpdatesAndNotify().catch((err) => updateLog.warning('Updater Issue', err))
		}, ( 30 * 60 * 1000))
		serveIPC.autoUpdater = autoUpdater
	},

	pollGame : async () => {
		if ( ! serveIPC.isGamePolling ) { return }

		const gameExe = `FarmingSimulator20${prefs.ver()}Game.exe`
	
		return require('node:child_process').exec(`tasklist /fi "IMAGENAME eq ${gameExe}" /fo csv /nh`, (err, stdout) => {
			if ( err ) {
				serveIPC.log.notice('game-process-poll', 'Polling failed', err)
				return
			}
	
			let gameIsRunning = false
	
			for ( const psLine of stdout.split('\n') ) {
				if ( psLine.split(',')?.[0] === `"${gameExe}"` ) {
					gameIsRunning = true
				}
			}
	
			if ( gameIsRunning && !serveIPC.isGameRunning ) {
				// log.log.debug('Game Started since last check', 'game-process-poll')
			} else if ( !gameIsRunning && serveIPC.isGameRunning ) {
				// log.log.debug('Game Stopped since last check', 'game-process-poll')
			}
			serveIPC.isGameRunning = gameIsRunning
		})
	},

	doCSVRow  : (entries) => entries.map((entry) => `"${typeof entry === 'string' ? entry.replaceAll('"', '""') : entry }"`).join(','),
	exportCSV : (collection) => {
		const csvTable = []
		const csvLog   = serveIPC.log.group('csv-export')

		csvTable.push(general.doCSVRow(['Mod', 'Title', 'Version', 'Author', 'ModHub', 'Link']))

		for ( const mod of serveIPC.modCollect.getModListFromCollection(collection) ) {
			const modHubID    = mod.modHub.id
			const modHubLink  = ( modHubID !== null ) ? general.doModHub(modHubID) : ''
			const siteLink    = serveIPC.storeSites.get(mod.fileDetail.shortName, '')
			const modHubYesNo = ( modHubID !== null ) ? 'yes' : 'no'
			csvTable.push(general.doCSVRow([
				`${mod.fileDetail.shortName}.zip`,
				mod.l10n.title,
				mod.modDesc.version,
				mod.modDesc.author,
				modHubYesNo,
				modHubLink !== '' ? modHubLink : siteLink
			]))
		}

		dialog.showSaveDialog(serveIPC.windowLib.win.main, {
			defaultPath : path.join(app.getPath('desktop'), `${serveIPC.modCollect.mapCollectionToName(collection)}.csv`),
			filters     : [{ name : 'CSV', extensions : ['csv'] }],
		}).then(async (result) => {
			if ( result.canceled ) {
				csvLog.debug('Save CSV Cancelled')
			} else {
				try {
					fs.writeFileSync(result.filePath, csvTable.join('\n'))
					app.addRecentDocument(result.filePath)
					serveIPC.windowLib.doDialogBox('main', { messageL10n : 'save_csv_worked' })
				} catch (err) {
					csvLog.warning('Could not save csv file', err)
					serveIPC.windowLib.doDialogBox('main', { type : 'warning', messageL10n : 'save_csv_failed' })
				}
			}
		}).catch((err) => {
			csvLog.warning('Could not save csv file', err)
		})
	},
	exportJSON : (collection) => {
		const jsonLog   = serveIPC.log.group('json-export')

		dialog.showSaveDialog(serveIPC.windowLib.win.main, {
			defaultPath : path.join(app.getPath('desktop'), `${serveIPC.modCollect.mapCollectionToName(collection)}.json`),
			filters     : [{ name : 'JSON', extensions : ['json'] }],
		}).then(async (result) => {
			if ( result.canceled ) {
				jsonLog.debug('Save JSON Cancelled')
			} else {
				try {
					fs.writeFileSync(result.filePath, JSON.stringify({
						collection_color       : parseInt(serveIPC.modCollect.getSafeNote(collection, 'color')),
						collection_description : serveIPC.modCollect.getSafeNote(collection, 'tagline'),
						download_direct        : [],
						download_unzip         : [],
						force_frozen           : serveIPC.modCollect.getSafeNote(collection, 'frozen'),
						game_version           : serveIPC.modCollect.getSafeNote(collection, 'version'),
						server_downloads       : serveIPC.modCollect.getSafeNote(collection, 'websiteDL'),
						server_id              : serveIPC.modCollect.getSafeNote(collection, 'fsg_bot'),
						server_name            : serveIPC.modCollect.getSafeNote(collection, 'server'),
						server_password        : serveIPC.modCollect.getSafeNote(collection, 'password'),
						server_website         : serveIPC.modCollect.getSafeNote(collection, 'website'),
					}, null, 4))
					app.addRecentDocument(result.filePath)
					serveIPC.windowLib.doDialogBox('main', { messageL10n : 'save_json_worked' })
				} catch (err) {
					jsonLog.warning('Could not save json file', err)
					serveIPC.windowLib.doDialogBox('main', { type : 'warning', messageL10n : 'save_json_failed' })
				}
			}
		}).catch((err) => {
			jsonLog.warning('Could not save json file', err)
		})
	},
	exportZIP : (selectedMods) => {
		const filePaths = []
		const zipLog    = serveIPC.log.group('zip-export')
	
		for ( const mod of serveIPC.modCollect.modColUUIDsToRecords(selectedMods) ) {
			filePaths.push([mod.fileDetail.shortName, mod.fileDetail.fullPath, mod.fileDetail.isFolder])
		}
	
		dialog.showSaveDialog(serveIPC.windowLib.win.main, {
			defaultPath : app.getPath('desktop'),
			filters     : [
				{ name : 'ZIP', extensions : ['zip'] },
			],
		}).then(async (result) => {
			if ( result.canceled ) {
				zipLog.debug('Export ZIP Cancelled')
			} else {
				try {
					serveIPC.loadWindow.open('makezip')
					serveIPC.loadWindow.total(filePaths.length, true)
					serveIPC.loadWindow.current(0, true)
	
					const zipOutput  = fs.createWriteStream(result.filePath)
					const zipArchive = makeZip('zip', {
						zlib : { level : 6 },
					})
					
					zipOutput.on('close', () => {
						zipLog.info('ZIP file created', result.filePath)
						app.addRecentDocument(result.filePath)
						serveIPC.loadWindow.hide()
					})
	
					zipArchive.on('error', (err) => {
						serveIPC.loadWindow.hide()
						zipLog.warning('Could not create zip file', err)
						setTimeout(() => {
							serveIPC.windowLib.doDialogBox('main', { type : 'warning', messageL10n : 'save_zip_failed' })
						}, 1500)
					})
	
					zipArchive.on('warning', (err) => {
						zipLog.warning('Could not create zip file', err)
					})
	
					zipArchive.on('entry', (entry) => {
						serveIPC.loadWindow.current()
						zipLog.info('Added file to ZIP', entry.name)
					})
	
					zipArchive.pipe(zipOutput)
	
					for ( const thisFile of filePaths ) {
						if ( thisFile[2] ) {
							zipArchive.directory(thisFile[1], thisFile[0])
						} else {
							zipArchive.file(thisFile[1], { name : `${thisFile[0]}.zip` })
						}
					}
	
					zipArchive.finalize()
	
				} catch (err) {
					zipLog.warning('Could not create zip file', err)
					serveIPC.loadWindow.hide()
					setTimeout(() => {
						serveIPC.windowLib.doDialogBox('main', { type : 'warning', messageL10n : 'save_zip_failed' })
					}, 1500)
				}
			}
		}).catch((err) => {
			zipLog.warning('Could not create zip file', err)
		})
	},
	importZIP : (collection) => {
		if ( serveIPC.isDownloading ) { return }
		const modDLLog = serveIPC.log.group('mod-download')
		const thisSite = serveIPC.storeNote.get(`${collection}.notes_website`, null)
		const thisDoDL = serveIPC.storeNote.get(`${collection}.notes_websiteDL`, false)
		const thisLink = `${thisSite}all_mods_download?onlyActive=true`

		if ( thisSite === null || !thisDoDL ) { return }

		serveIPC.windowLib.doDialogBox('main', {
			titleL10n : 'download_title',
			message   : `${serveIPC.__('download_started')} :: ${serveIPC.modCollect.mapCollectionToName(collection)}\n${serveIPC.__('download_finished')}`,
		})

		serveIPC.isDownloading = true
		modDLLog.info('Downloading Collection', collection)
		modDLLog.debug('Download Link', thisLink)

		serveIPC.dlRequest = net.request(thisLink)

		serveIPC.dlRequest.on('response', (response) => {
			modDLLog.info('Got download', response.statusCode)

			if ( response.statusCode < 200 || response.statusCode >= 400 ) {
				serveIPC.windowLib.doDialogBox('main', {
					type      : 'error',
					titleL10n : 'download_title',
					message   : `${serveIPC.__('download_failed')} :: ${serveIPC.modCollect.mapCollectionToName(collection)}`,
				})
				serveIPC.isDownloading = false
			} else {
				serveIPC.loadWindow.open('download', true)

				serveIPC.loadWindow.total(response.headers['content-length'] || 0, true, true)
				serveIPC.loadWindow.current(0, true, true)

				const dlPath      = path.join(app.getPath('temp'), `${collection}.zip`)
				const writeStream = fs.createWriteStream(dlPath)

				response.pipe(writeStream)
				response.on('data', (chunk) => { serveIPC.loadWindow.current(chunk.length, false, true) })

				writeStream.on('finish', () => {
					writeStream.close()
					modDLLog.info('Download complete, unzipping')
					try {
						let zipBytesSoFar   = 0
						const zipBytesTotal = fs.statSync(dlPath).size

						serveIPC.loadWindow.open('zip')
						serveIPC.loadWindow.total(100, true)

						const zipReadStream  = fs.createReadStream(dlPath)

						zipReadStream.on('data', (chunk) => {
							zipBytesSoFar += chunk.length
							serveIPC.loadWindow.current(((zipBytesSoFar/zipBytesTotal)*100).toFixed(2), true)
						})

						zipReadStream.on('error', (err) => {
							serveIPC.loadWindow.hide()
							serveIPC.isDownloading = false
							modDLLog.danger('Download unzip failed', err)
						})

						zipReadStream.on('end', () => {
							modDLLog.info('Unzipping complete')
							zipReadStream.close()
							fs.unlinkSync(dlPath)
							serveIPC.isDownloading = false
							serveIPC.refFunc.processModFolders(true)
						})
						const extract = unzip.Extract({ path : serveIPC.modCollect.mapCollectionToFolder(collection) })

						zipReadStream.pipe(extract)

						extract.on('error', (err) => {
							serveIPC.loadWindow.hide()
							serveIPC.isDownloading = false
							modDLLog.danger('Download unzip failed', err)
						})
					} catch (err) {
						modDLLog.danger('Download failed', response.statusCode, err)
						serveIPC.loadWindow.hide()
					}
				})
			}
		})
		serveIPC.dlRequest.on('abort', () => {
			modDLLog.notice('Download canceled')
			serveIPC.isDownloading = false
			serveIPC.loadWindow.hide()
		})
		serveIPC.dlRequest.on('error', (err) => {
			serveIPC.windowLib.doDialogBox('main', {
				type      : 'error',
				titleL10n : 'download_title',
				message   : `${serveIPC.__('download_failed')} :: ${err}`,
			})
			modDLLog.warning('Network error', err)
			serveIPC.isDownloading = false
			serveIPC.loadWindow.hide()
		})
		serveIPC.dlRequest.end()
	},

	showFileDialog : ({isFolder = true, defaultPath = null, filterAll = true, extraFilter = null, callback = null, parent = 'main'} = {}) => {
		const filters = []

		if ( extraFilter !== null ) { filters.push(extraFilter) }
		if ( filterAll !== null )   { filters.push({ name : 'All', extensions : ['*'] })}
		
		dialog.showOpenDialog(serveIPC.windowLib.win[parent], {
			properties  : [isFolder ? 'openDirectory' :'openFile'],
			defaultPath : defaultPath || app.getPath('home'),
			filters     : filters,
		}).then((result) => {
			if ( ! result.canceled ) {
				if ( typeof callback === 'function' ) {
					callback(result)
				} else {
					serveIPC.log.debug('file-folder-chooser', 'Invalid callback supplied')
				}
			} else {
				serveIPC.log.info('file-folder-chooser', 'Action canceled by user')
			}
		}).catch((err) => {
			serveIPC.log.danger('file-folder-chooser', 'Could not read specified file', err)
		})
	},
	
	importJSON_process : (filename) => {
		const jsonLog = serveIPC.log.group('json-import')
		try {
			const import_json = JSON.parse(fs.readFileSync(filename))
			const [isValid, errors] = general.importJSON_check(import_json)
			if ( !isValid ) {
				serveIPC.windowLib.doDialogBox('main', { type : 'warning', messageL10n : 'import_json_read_failed' })
				const errorList = errors.map((x) => x.message).join(' -- ')
				jsonLog.warning('Could not validate JSON file', errorList)
				return
			}
			serveIPC.windowLib.createNamedWindow('importjson', {
				thisImport   : import_json,
			})
		} catch (err) {
			jsonLog.warning('Could not load JSON file', err)
			serveIPC.windowLib.doDialogBox('main', { type : 'warning', messageL10n : 'import_json_load_failed' })
		}
	},

	importJSON_check : (parsed_json) => {
		const Ajv           = require('ajv')
		const addFormats    = require('ajv-formats')
		const ajv           = new Ajv({strict : false})
		addFormats(ajv)
		const import_schema = {
			properties : {
				collection_color       : { type : 'integer', maximum : 8, minimum : 0 },
				collection_description : { type : 'string', maxLength : 255 },
				download_direct        : {
					type  : 'array',
					items : { type : 'string', format : 'uri' },
				},
				download_unzip        : {
					type  : 'array',
					items : { type : 'string', format : 'uri' },
				},
				force_frozen          : { type : 'boolean', default : false },
				game_version          : {
					type : 'integer',
					enum : [25, 22, 19, 17, 15, 13],
				},
				server_downloads      : { type : 'boolean', default : false },
				server_id             : { type : 'string', maxLength : 255 },
				server_name           : { type : 'string', maxLength : 255 },
				server_password       : { type : 'string', maxLength : 100 },
				server_website        : { anyOf : [
					{ type : 'string', maxLength : 255, format : 'uri' },
					{ type : 'string', maxLength : 0 },
				]},
			},
			required   : [
				'collection_color',
				'collection_description',
				'force_frozen',
				'game_version',
				'server_downloads',
				'server_id',
				'server_name',
				'server_password',
				'server_website'
			],
			type       : 'object',
		}
		const isValid = ajv.validate(import_schema, parsed_json)
		return [isValid, ajv.errors]
	},

	importJSON_download : (uri, unpack, collection) => {
		if ( serveIPC.isDownloading ) { return }
		const modDLLog = serveIPC.log.group('mod-download')

		serveIPC.isDownloading = true
		modDLLog.info('Downloading Collection', collection)
		modDLLog.debug('Download Link', uri)

		serveIPC.dlRequest = net.request(uri)

		serveIPC.dlRequest.on('response', (response) => {
			modDLLog.info('Got download', response.statusCode)

			if ( response.statusCode < 200 || response.statusCode >= 400 ) {
				serveIPC.windowLib.doDialogBox('importjson', {
					type      : 'error',
					titleL10n : 'download_title',
					message   : `${serveIPC.__('download_failed')} :: ${serveIPC.modCollect.mapCollectionToName(collection)}`,
				})
				serveIPC.isDownloading = false
			} else {
				serveIPC.loadJSON.open('download', true)

				serveIPC.loadJSON.total(response.headers['content-length'] || 0, true, true)
				serveIPC.loadJSON.current(0, true, true)

				const dlFile = new URL(uri).pathname.split('/').filter(Boolean).pop()

				const dlPath      = unpack ?
					path.join(app.getPath('temp'), `${collection}.zip`) :
					path.join(serveIPC.modCollect.mapCollectionToFolder(collection), dlFile)
				
				if ( !unpack && fs.existsSync(dlPath) ) { fs.rmSync(dlPath) }
				
				const writeStream = fs.createWriteStream(dlPath)

				response.pipe(writeStream)
				response.on('data', (chunk) => { serveIPC.loadJSON.current(chunk.length, false, true) })

				writeStream.on('finish', () => {
					writeStream.close()
					if ( !unpack ) {
						modDLLog.info('Download complete, finished!')
						modDLLog.info('Unzipping complete')
						serveIPC.isDownloading = false
						serveIPC.loadJSON.hide()
						serveIPC.refFunc.processModFolders(true)
						return
					}

					modDLLog.info('Download complete, unzipping')
					try {
						let zipBytesSoFar   = 0
						const zipBytesTotal = fs.statSync(dlPath).size

						serveIPC.loadJSON.open('zip')
						serveIPC.loadJSON.total(100, true)

						const zipReadStream  = fs.createReadStream(dlPath)

						zipReadStream.on('data', (chunk) => {
							zipBytesSoFar += chunk.length
							serveIPC.loadJSON.current(((zipBytesSoFar/zipBytesTotal)*100).toFixed(2), true)
						})

						zipReadStream.on('error', (err) => {
							serveIPC.loadJSON.hide()
							serveIPC.isDownloading = false
							modDLLog.danger('Download unzip failed', err)
						})

						zipReadStream.on('end', () => {
							modDLLog.info('Unzipping complete')
							zipReadStream.close()
							fs.unlinkSync(dlPath)
							serveIPC.isDownloading = false
							serveIPC.loadJSON.hide()
							serveIPC.refFunc.processModFolders(true)
						})
						const extract = unzip.Extract({ path : serveIPC.modCollect.mapCollectionToFolder(collection) })

						zipReadStream.pipe(extract)

						extract.on('error', (err) => {
							serveIPC.loadJSON.hide()
							serveIPC.isDownloading = false
							modDLLog.danger('Download unzip failed', err)
						})
					} catch (err) {
						modDLLog.danger('Download failed', response.statusCode, err)
						serveIPC.loadJSON.hide()
					}
				})
			}
		})
		serveIPC.dlRequest.on('abort', () => {
			modDLLog.notice('Download canceled')
			serveIPC.isDownloading = false
			serveIPC.loadJSON.hide()
		})
		serveIPC.dlRequest.on('error', (err) => {
			serveIPC.windowLib.doDialogBox('importjson', {
				type      : 'error',
				titleL10n : 'download_title',
				message   : `${serveIPC.__('download_failed')} :: ${err}`,
			})
			modDLLog.warning('Network error', err)
			serveIPC.isDownloading = false
			serveIPC.loadJSON.hide()
		})
		serveIPC.dlRequest.end()
	},
}

// MARK: DISCORD
const discord = {
	discordID  : '1165310050013827123',
	DiscordRPC : require('discord-rpc'),
	thisLog    : null,
	thisRPC    : null,

	init       : () => {
		discord.thisLog = serveIPC.log.group('discord-rpc')
		if ( ! serveIPC.storeSet.get('use_discord', true ) ) {
			discord.thisLog.notice('Discord Rich Presence Disabled')
			return
		}
		discord.thisLog.notice('Discord Rich Presence Enabled')
		discord.thisRPC = new discord.DiscordRPC.Client({transport : 'ipc'})
		discord.thisRPC.login({ clientId : discord.discordID }).catch((err) => {
			discord.thisLog.notice('Discord Error', err)
		})
		discord.thisRPC.on('ready', () => {
			setInterval(() => { discord.setActivity() }, 15e3)
		})
		discord.thisRPC.on('error', (err) => {
			discord.thisLog.notice('Discord Error', err)
		})
	},
	setActivity : async () => {
		if ( !discord.thisRPC ) { return }
		if ( !serveIPC.windowLib.win.main ) { return }
	
		const custom_state  = serveIPC.storeSet.get('use_discord_c1', '' )
		const custom_detail = serveIPC.storeSet.get('use_discord_c2', '' )
		const discord_verb  = serveIPC.isGameRunning ? 'Playing' : 'Active'
	
		discord.thisRPC.setActivity({
			details        : custom_detail !== '' ? custom_detail : `${discord_verb} Collection: \n${serveIPC.gameSetOverride.folder !== null && typeof serveIPC.gameSetOverride.folder !== 'undefined' ? path.basename(serveIPC.gameSetOverride.folder) : '--'}`,
			instance       : true,
			largeImageKey  : 'fsgmaicon_large',
			largeImageText : `FSG Mod Assistant v.${!app.isPackaged ? 'NEXT' : app.getVersion()}`,
			state          : custom_state !== '' ? custom_state : `Managing ${serveIPC.modCollect.modFullCount} Mods`,
	
			buttons : [
				{label : 'Get Mod Assistant', url : 'https://github.com/FSGModding/FSG_Mod_Assistant/releases/latest'},
				{label : 'Visit FSG Website', url : 'https://farmsimgame.com/'}
			],
		}).catch((err) => {
			discord.thisLog.notice('Discord Error', err)
		})
	},
}

// MARK: WIZARD
const wizard = {
	initMain    : () => {
		const theseFinds = wizard.getSettings(true, true)

		if ( theseFinds.games[22].length !== 0 ) {
			serveIPC.path.game = theseFinds.games[22][0][1]
		}
		if ( theseFinds.settings[22].length !== 0 ) {
			serveIPC.path.setFile = theseFinds.settings[22][0]
		}
		serveIPC.path.setFolder = theseFinds.settings.base
	},

	getSettings : (only22 = false, noMods = false) => {
		const settings     = wizard.getSettings_settings()
		const games        = wizard.getSettings_game(only22)

		return {
			games        : games,
			mods         : !noMods ? [25, 22, 19, 17, 15, 13].map((x) => ({ ver : x, ...wizard.getSettings_mods(settings[x])})) : null,
			settings     : settings,
		}
	},
	getSettings_game : (only22 = false) => {
		const steamFolders = wizard.getSteamFolders()

		// Steam library-relative paths use path.join segments (not a hardcoded backslash string) so they
		// resolve correctly whichever OS this runs on; the absolute eShop/Epic/XBox paths below are
		// genuinely Windows-only install locations and are expected to simply not match elsewhere.
		const allGameGuesses = {
			13 : [
				['eShop', 'C:\\Program Files (x86)\\Farming Simulator 2013\\FarmingSimulator2013.exe'],
				['Steam', path.join('steamapps', 'common', 'Farming Simulator 13', 'FarmingSimulator2013.exe')],
				['Epic',  'C:\\Program Files\\Epic Games\\FarmingSimulator13\\FarmingSimulator2013.exe'],
			],
			15 : [
				['Epic',  'C:\\Program Files\\Epic Games\\FarmingSimulator15\\FarmingSimulator2015Game.exe'],
				['eShop', 'C:\\Program Files (x86)\\Farming Simulator 15\\FarmingSimulator2015Game.exe'],
				['Steam', path.join('steamapps', 'common', 'Farming Simulator 15', 'FarmingSimulator2015Game.exe')],
			],
			17 : [
				['Epic',  'C:\\Program Files\\Epic Games\\FarmingSimulator17\\FarmingSimulator2017.exe'],
				['eShop', 'C:\\Program Files (x86)\\Farming Simulator 2017\\FarmingSimulator2017.exe'],
				['Steam', path.join('steamapps', 'common', 'Farming Simulator 17', 'FarmingSimulator2017.exe')],
			],
			19 : [
				['eShop', 'C:\\Program Files (x86)\\Farming Simulator 2019\\FarmingSimulator2019.exe'],
				['Steam', path.join('steamapps', 'common', 'Farming Simulator 19', 'FarmingSimulator2019.exe')],
				['Epic',  'C:\\Program Files\\Epic Games\\FarmingSimulator19\\FarmingSimulator2019.exe'],
				['XBox',  'C:\\XboxGames\\Farming Simulator 19 - Window 10 Edition\\Content\\gamelaunchhelper.exe'],
			],
			22 : [
				['eShop', 'C:\\Program Files (x86)\\Farming Simulator 2022\\FarmingSimulator2022.exe'],
				['Steam', path.join('steamapps', 'common', 'Farming Simulator 22', 'FarmingSimulator2022.exe')],
				['Epic',  'C:\\Program Files\\Epic Games\\FarmingSimulator22\\FarmingSimulator2022.exe'],
				['XBox',  'C:\\XboxGames\\Farming Simulator 22 - Window 10 Edition\\Content\\gamelaunchhelper.exe'],
			],
			25 : [
				['eShop', 'C:\\Program Files (x86)\\Farming Simulator 2025\\FarmingSimulator2025.exe'],
				['Steam', path.join('steamapps', 'common', 'Farming Simulator 25', 'FarmingSimulator2025.exe')],
				['Epic',  'C:\\Program Files\\Epic Games\\FarmingSimulator25\\FarmingSimulator2025.exe'],
				['XBox',  'C:\\XboxGames\\Farming Simulator 25 - Window 10 Edition\\Content\\gamelaunchhelper.exe'],
			],
		}

		const foundGames = {}
		for ( const versionKey of only22 ? [22] : Object.keys(allGameGuesses) ) {
			const gameTypes = allGameGuesses[versionKey]
			foundGames[versionKey] = []
			for ( const [typeKey, typePath] of Object.values(gameTypes) ) {
				if ( typeKey !== 'Steam' ) {
					if ( fs.existsSync(typePath) ) {
						foundGames[versionKey].push([typeKey, typePath])
					}
				} else {
					for ( const thisSteam of steamFolders ) {
						if ( fs.existsSync(path.join(thisSteam, typePath)) ) {
							foundGames[versionKey].push([typeKey, path.join(thisSteam, typePath)])
						}
					}
				}
			}
		}
		return foundGames
	},
	getSettings_mods : (settingsPaths) => {
		const returnObj = {
			isModFolder : false,
			baseModFolder : null,
			hasCollections : [],
		}
		for ( const modFolder of settingsPaths ) {
			const thisModFolder = path.join(path.dirname(modFolder), 'mods')
			if ( fs.existsSync(thisModFolder) ) {
				returnObj.baseModFolder = thisModFolder
				const folderContents = fs.readdirSync(thisModFolder, { withFileTypes : true })
				for ( const thisEntry of folderContents ) {
					if ( thisEntry.isDirectory() && ! thisEntry.name.startsWith('FS')) {
						returnObj.hasCollections.push(path.join(thisModFolder, thisEntry.name))
					}
					if ( !returnObj.isModFolder && thisEntry.name.endsWith('.zip') ) {
						returnObj.isModFolder = true
					}
				}
			}
		}
		return returnObj
	},
	getSettings_settings : () => {
		const settingsPaths = {
			base : new Set([
				path.join(app.getPath('documents'), 'My Games'),
				path.join(app.getPath('home'), 'OneDrive', 'Documents', 'My Games'),
				path.join(app.getPath('home'), 'Documents', 'My Games')
			]),
			// Each version's own Steam App ID -- needed on Linux/macOS below, where gameSettings.xml and
			// the sibling mods/ folder live inside THAT version's own Proton compatdata prefix, not a
			// real Documents folder, so every version needs its own prefix path rather than one shared
			// base root. IDs confirmed against steamdb.info for each version's base/standard edition.
			ver : [
				[25, 'FarmingSimulator2025', 2300320],
				[22, 'FarmingSimulator2022', 1248130],
				[19, 'FarmingSimulator2019', 787860],
				[17, 'FarmingSimulator2017', 447020],
				[15, 'FarmingSimulator2015', 313160],
				[13, 'FarmingSimulator2013', 220260],
			],
		}

		// Non-Windows only -- see the per-version compatdata path built below. getSteamFolders() is the
		// same Steam-library discovery getSettings_game() already uses (native/Flatpak/.local roots,
		// multi-library aware), so a user's non-default Steam library location is covered consistently
		// by both functions instead of two separate implementations.
		const steamFolders = process.platform === 'win32' ? [] : wizard.getSteamFolders()

		const foundSettings = { base : '' }
		for ( const version of settingsPaths.ver ) {
			const theseBasePaths = new Set(settingsPaths.base)
			for ( const steamFolder of steamFolders ) {
				// Confirmed exact shape (FS25, App ID 2300320): <library>/steamapps/compatdata/<appid>/
				// pfx/drive_c/users/steamuser/Documents/My Games -- the fake Windows Documents root
				// inside that version's own Wine/Proton prefix. A prefix that was never created (that
				// version never launched once under Proton) simply won't exist, so the existsSync
				// checks below skip it the same as any other unmatched candidate -- no special case
				// needed for "not installed on Linux."
				theseBasePaths.add(path.join(
					steamFolder, 'steamapps', 'compatdata', String(version[2]), 'pfx',
					'drive_c', 'users', 'steamuser', 'Documents', 'My Games'
				))
			}

			const thesePaths = [...theseBasePaths].map((basePath) => {
				if ( version[0] === 22 && foundSettings.base === '' ) {
					const containFolder = path.join(basePath, version[1])
					if ( fs.existsSync(containFolder) ) {
						foundSettings.base = containFolder
					}
				}
				const fullPath = path.join(basePath, version[1], 'gameSettings.xml')
				return fs.existsSync(fullPath) ? fullPath : null
			}).filter((x) => x !== null)
			foundSettings[version[0]] = thesePaths
		}

		return foundSettings
	},
	// Discover every Steam library folder on this machine, any platform. Factored out of
	// getSettings_game() so getSettings_settings() (above) can reuse the exact same registry/Flatpak-
	// root discovery when locating each version's Proton compatdata prefix on Linux/macOS, rather than
	// a second, divergeable copy of the same logic.
	getSteamFolders : () => {
		let steamFolders = []

		if ( process.platform === 'win32' ) {
			// Windows: Steam's own install path lives in the registry; everything else (including
			// additional library drives) is listed inside that install's libraryfolders.vdf.
			let steamPath2VDF = null
			try {
				const steamPathRaw = require('node:child_process').spawnSync('reg query HKLM\\SOFTWARE\\Wow6432Node\\Valve\\Steam /v InstallPath', { shell : true })
				steamPath2VDF = steamPathRaw.error ? false : [...steamPathRaw.stdout.toString().matchAll(/REG_SZ\s*(.+?)$/gm)][0][1]
			} catch {
				steamPath2VDF = false
			}

			if ( steamPath2VDF !== false && steamPath2VDF !== null ) {
				steamFolders = wizard.getSteamLibraryFolders(path.join(steamPath2VDF, 'steamapps', 'libraryfolders.vdf'))
			}
		} else {
			// Linux / macOS: no registry, no single "the" Steam install -- check every place Steam is
			// known to put itself (native package, Flatpak, or a plain ~/.steam symlink) and merge
			// whichever of these actually exist. Confirmed layout: see "FS25 on Linux via Proton" notes.
			const candidateSteamRoots = [
				path.join(app.getPath('home'), '.steam', 'steam'),
				path.join(app.getPath('home'), '.local', 'share', 'Steam'),
				path.join(app.getPath('home'), '.var', 'app', 'com.valvesoftware.Steam', '.local', 'share', 'Steam'),
				path.join(app.getPath('home'), 'Library', 'Application Support', 'Steam'),
			]

			for ( const steamRoot of candidateSteamRoots ) {
				steamFolders.push(...wizard.getSteamLibraryFolders(path.join(steamRoot, 'steamapps', 'libraryfolders.vdf')))
			}
		}

		return steamFolders
	},
	// Read a Steam `libraryfolders.vdf` and return every library path it lists.
	getSteamLibraryFolders : (vdfPath) => {
		if ( ! fs.existsSync(vdfPath) ) { return [] }
		const steamVDFFile = fs.readFileSync(vdfPath, {encoding : 'utf8'})
		return [...steamVDFFile.matchAll(/^\s+"path"\s+"(.+?)"/gm)].map((x) => x[1])
	},
}

// MARK: COMMON SEND
const commonSend = {
	settings : () => [
		serveIPC.storeSet.store,
		serveIPC.devControls,
		[...serveIPC.modFolders]
	],
}

// MARK: MENU
const menu = {
	icon : (label, click = null, icon = null, extras = {}) => {
		const thisMenuItem = extras
		thisMenuItem.label = label
		if ( click !== null ) { thisMenuItem.click = click }
		if ( icon !== null )  { thisMenuItem.icon = serveIPC.windowLib.contextIcons[icon] }
		return thisMenuItem
	},
	iconL10n : (label, click = null, icon = null, extras = {}) => menu.icon(serveIPC.__(label), click, icon, extras),
	text     : (label, click = null, extras = {}) => menu.icon(label, click, null, extras),
	textL10n : (label, click = null, extras = {}) => menu.icon(serveIPC.__(label), click, null, extras),

	sep : { type : 'separator' },

	page_find : ( thisMod ) => [
		menu.iconL10n('select_in_main', null, 'mod', {sublabel : thisMod.name, enabled : false} ),
		menu.sep,
		...thisMod.collect.map((x) => menu.icon(
			`${x.name} :: ${x.version}`,
			() => {
				serveIPC.windowLib.sendAndFocusValid('main', 'select:withText', x.fullId, thisMod.name)
			},
			'sendCheck'
		))
	],
	page_main_col : ( collection ) => {
		const subLabel  = serveIPC.modCollect.mapCollectionToFullName(collection)
		const colFolder = serveIPC.modCollect.mapCollectionToFolder(collection)
		return [
			{
				icon     : serveIPC.windowLib.contextIcons.collection,
				label    : serveIPC.__('context_main_title').padEnd(subLabel.length, ' '),
				sublabel : subLabel,
			},
			menu.sep,
			{
				click   : () => { gameSet.change(collection) },
				enabled : (colFolder !== serveIPC.gameSetOverride.folder),
				icon    : serveIPC.windowLib.contextIcons.active,
				label   : serveIPC.__('list-active'),
			},
			menu.sep,
			{
				click : () => { shell.openPath(serveIPC.modCollect.mapCollectionToFolder(collection))},
				icon  : serveIPC.windowLib.contextIcons.openExplorer,
				label : serveIPC.__('open_folder'),
			},
			menu.sep,
			{
				click : () => { general.exportJSON(collection) },
				icon  : serveIPC.windowLib.contextIcons.save,
				label : serveIPC.__('save_json'),
			}
		]
	},

	snip_copy : () => [menu.iconL10n('context_copy', null, 'copy', { role : 'copy' })],
	snip_cut_copy_paste : () => [
		menu.iconL10n('context_select_all', null, 'active', { role : 'selectAll' } ),
		menu.sep,
		menu.iconL10n('context_cut', null, 'cut', { role : 'cut' }),
		...menu.snip_copy(),
		menu.iconL10n('context_paste', null, 'paste', { role : 'paste' }),
	],

	doDepReq : (x, thisCollect) => {
		const thisMenuItem = menu.getDepReq(x, thisCollect)
		return {
			click : () => {
				switch ( thisMenuItem[0] ) {
					case 2:
						// select in main window
						serveIPC.windowLib.sendToValidWindow('main', 'select:withText', thisMenuItem[2], x)
						break
					case 1:
						// send to find window
						serveIPC.windowLib.raiseOrOpen('find', () => {
							serveIPC.windowLib.sendToValidWindow('find', 'find:filterText', x)
						})
						break
					default:
						clipboard.writeText(x, 'selection')
						break
				}
			},
			label : x,
			icon  : thisMenuItem[1],
		}
	},

	getDepReq : (shortName, collectKey) => {
		const thisShortMap = serveIPC.modCollect.shortNames[shortName]
		if ( Array.isArray(thisShortMap) ) {
			for ( const thisEntry of thisShortMap ) {
				if (thisEntry[0] === collectKey) {
					// found in current collection
					return [2, serveIPC.windowLib.contextIcons.thumbUp, `${collectKey}--${thisEntry[1]}`]
				}
			}
		} else {
			// not found at all
			return [0, serveIPC.windowLib.contextIcons.thumbDown, null]
		}
		// found in different collection
		return [1, serveIPC.windowLib.contextIcons.externalSite, null]
	},
}

// MARK: MODHUB
const modHub = {
	file_22 : 'modHubDataCombo.json',
	file_25 : 'modHubDataCombo25.json',
	isInit  : false,
	log     : null,
	path_22 : null,
	path_25 : null,

	init : () => {
		if ( ! modHub.isInit ) {
			modHub.log     = serveIPC.log.group('modhub-cache')
			modHub.isInit  = true
			modHub.path_22 = path.join(app.getPath('userData'), modHub.file_22)
			modHub.path_25 = path.join(app.getPath('userData'), modHub.file_25)
		}
	},
	load : () => {
		modHub.init()
		try {
			const oldModHub  = require('./oldModHub.json')

			let jsonData22 = { mods : {}, recent : [], version : {} }
			let jsonData25 = { mods : {}, recent : [], version : {} }

			if ( fs.existsSync(modHub.path_22 ) ) {
				const rawData22  = fs.readFileSync(modHub.path_22)
				jsonData22 = JSON.parse(rawData22)
			}
			if ( fs.existsSync(modHub.path_25 ) ) {
				const rawData25  = fs.readFileSync(modHub.path_25)
				jsonData25 = JSON.parse(rawData25)
			}

			serveIPC.modCollect.modHubList = {
				mods : { ...oldModHub.mods, ...jsonData22.mods, ...jsonData25.mods},
				last : [...jsonData22.recent, ...jsonData25.recent],
			}
			serveIPC.modCollect.modHubVersion = { ...oldModHub.versions, ...jsonData22.version, ...jsonData25.version}

			modHub.log.debug('Loaded', modHub.file_22, modHub.file_25)
		} catch (err) {
			modHub.log.warning('Loading failed', modHub.file_22, modHub.file_25, err)
		}
	},
	refresh : () => {
		modHub.init()
		if ( net.isOnline() ) {
			const request_22 = net.request('https://jtsage.dev/modHubData22_combo.json')

			request_22.setHeader('pragma', 'no-cache')

			request_22.on('response', (response) => {
				modHub.log.info('Got', modHub.file_22, response.statusCode)
				let responseData = ''

				response.on('error', (err) => {
					modHub.log.info('Network error', err)
				})

				response.on('data', (chunk) => { responseData = responseData + chunk.toString() })
				response.on('end',  () => {
					fs.writeFileSync(modHub.path_22, responseData)
					modHub.load()
				})
			})
			request_22.on('abort', () => {
				modHub.load()
				modHub.log.info('Network abort')
			})
			request_22.on('error', (err) => {
				modHub.load()
				modHub.log.info('Network error', err)
			})
			request_22.end()

			const request_25 = net.request('https://jtsage.dev/modHubData25_combo.json')

			request_25.setHeader('pragma', 'no-cache')

			request_25.on('response', (response) => {
				modHub.log.info('Got', modHub.file_25, response.statusCode)
				let responseData = ''

				response.on('error', (err) => {
					modHub.log.info('Network error', err)
				})

				response.on('data', (chunk) => { responseData = responseData + chunk.toString() })
				response.on('end',  () => {
					fs.writeFileSync(modHub.path_25, responseData)
					modHub.load()
				})
			})
			request_25.on('abort', () => {
				modHub.load()
				modHub.log.info('Network abort')
			})
			request_25.on('error', (err) => {
				modHub.load()
				modHub.log.info('Network error', err)
			})
			request_25.end()
		}
	},
}

// MARK: PROCESSOR
const processor = {
	isInit : false,
	log    : null,

	init : () => {
		if ( ! processor.isInit ) {
			processor.log    = serveIPC.log.group('mod-processor')
			processor.isInit = true
		}
	},

	watcher : (eventType, fileName, folder) => {
		if ( eventType === 'rename' && ! fileName.endsWith('.tmp') && ! fileName.endsWith('.crdownload')) {
			processor.log.debug('Folders now dirty', path.basename(folder), fileName)
			general.toggleFolderDirty()
		}
	},

	handleMissing : (hash, fullPath) => {
		const retValue = {
			doDelete  : true, // Unchecked, but default action
			doMove    : false,
			doOffline : false,
			folder    : 'fullPath',
			newFolder : null,
		}
		
		const folderInfo = serveIPC.storeNote.get(hash)
		const hasExtra   = typeof folderInfo === 'object'
		
		const thisMessage = [
			serveIPC.__('bad_folder_blurb'),
			'\n\n',
			serveIPC.__('bad_folder_folder'),
			fullPath,
			hasExtra ? `\n\n${serveIPC.__('bad_folder_extra')}` : ''
		].join('')
		
		const userChoice = dialog.showMessageBoxSync(serveIPC.windowLib.win.main, {
			cancelId  : 1,
			defaultId : 0,
			message   : thisMessage,
			title     : serveIPC.__('bad_folder_title'),
			type      : 'warning',
		
			buttons : [
				serveIPC.__('bad_folder_action_delete'),
				serveIPC.__('bad_folder_action_offline'),
				serveIPC.__('bad_folder_action_move'),
			],
		})
		
		switch (userChoice) {
			case 1:
				retValue.doOffline = true
				break
			case 2: {
				const newFolder = dialog.showOpenDialogSync(serveIPC.windowLib.win.main, {
					properties  : ['openDirectory'],
					defaultPath : serveIPC.path.last ?? app.getPath('home'),
				})
				if ( typeof newFolder !== 'undefined') {
					const potentialFolder = newFolder[0]
				
					serveIPC.path.last = path.resolve(path.join(potentialFolder, '..'))
				
					for ( const thisPath of serveIPC.modFolders ) {
						if ( path.relative(thisPath, potentialFolder) === '' ) {
							processor.log.notice('Move Folder', 'canceled, already tracked!')
							return retValue
						}
					}
				
					const newCollectKey = serveIPC.modCollect.getFolderHash(potentialFolder)
		
					retValue.newFolder = potentialFolder
					retValue.doMove    = true
					for ( const key in folderInfo ) {
						serveIPC.storeNote.set(`${newCollectKey}.${key}`, folderInfo[key])
					}
					serveIPC.storeNote.delete(hash)
				}
				break
			}
			default:
				break
		}
		
		return retValue
	},

	readOnDisk : () => {
		processor.init()
		serveIPC.modCollect.syncSafe = serveIPC.storeSet.get('use_one_drive', false)
		serveIPC.modCollect.clearAll()
	
		const offlineFolders = []
	
		for ( const oldWatcher of serveIPC.watch.folders ) { oldWatcher.close() }
	
		serveIPC.watch.folders = []
		// Cleaner for no-longer existing folders, set watcher for others
		for ( const folder of serveIPC.modFolders ) {
			if ( ! fs.existsSync(folder) ) {
				const colHash     = serveIPC.modCollect.getMD5FromFolder(folder)
				const isRemovable = serveIPC.storeNote.get(`${colHash}.notes_removable`, false)
	
				if ( !isRemovable ) {
					const folderAction = processor.handleMissing(colHash, folder)
	
					if ( folderAction.doOffline ) {
						serveIPC.storeNote.set(`${colHash}.notes_removable`, true)
						offlineFolders.push(folder)
					} else if ( folderAction.doMove ) {
						serveIPC.modFolders.add(folderAction.newFolder)
						serveIPC.modFolders.delete(folder)
	
						const thisWatch = fs.watch(folderAction.newFolder, (eventType, fileName) => { processor.watcher(eventType, fileName, folderAction.newFolder) })
						thisWatch.on('error', (err) => { processor.log.warning('Folder Watch Error', folderAction.newFolder, err) })
						serveIPC.watch.folders.push(thisWatch)
					} else {
						processor.log.warning('Folder missing, removing', folder)
						serveIPC.modFolders.delete(folder)
					}
				} else {
					offlineFolders.push(folder)
				}
			} else {
				const thisWatch = fs.watch(folder, (eventType, fileName) => { processor.watcher(eventType, fileName, folder) })
				thisWatch.on('error', (err) => { processor.log.warning('Folder Watch Error', folder, err) })
				serveIPC.watch.folders.push(thisWatch)
			}
		}
	
		prefs.saveFolders()
	
		for ( const folder of serveIPC.modFolders ) {
			if ( ! offlineFolders.includes(folder) ) {
				const thisCollectionStats = serveIPC.modCollect.addCollection(folder)
	
				serveIPC.loadWindow.total(thisCollectionStats?.fileCount ?? 0)
			} else {
				serveIPC.modCollect.addCollection(folder, true)
			}
		}
	
		serveIPC.modCollect.processMods()
	},

	addFolderTracking : (folder, overrideVersion = null, json_import = false) => {
		const newVersion = overrideVersion !== null ? overrideVersion : prefs.ver()
		const collectKey = serveIPC.modCollect.getFolderHash(folder)
		if ( serveIPC.modCollect.collections.has(collectKey) ) {
			if ( json_import ) { return }
			serveIPC.windowLib.doDialogBox('main', {
				type        : 'error',
				messageL10n : 'drop_folder_exists',
			})
			return
		}
		serveIPC.modFolders.add(folder)
		general.toggleFolderDirty()
		prefs.saveFolders()
		serveIPC.storeNote.set(`${collectKey}.notes_version`, newVersion)
		serveIPC.storeNote.set(`${collectKey}.notes_add_date`, new Date())
	},
}

// MARK: PREFS
const prefs = {
	setOrDelete : (store, key, value) => {
		if ( value === '' ) {
			store.delete(key)
		} else {
			store.set(key, value)
		}
	},

	saveFolders : () => {
		serveIPC.storeSet.set('modFolders', [...serveIPC.modFolders])
	},

	basePath : () => path.dirname(prefs.verGet('game_settings', prefs.ver())),
	unVerKey : (key) => parseInt(key.split('_')[2] || 22),
	ver      : () => serveIPC.storeSet.get('game_version'),
	verGet   : (key, version = 22 ) => serveIPC.storeSet.get(prefs.verKey(key, version)),
	verKey   : (key, version = 22 ) => `${key}_${version}`,
	verSet   : (key, value, version = 22) => {
		serveIPC.storeSet.set(prefs.verKey(key, version), value)
	},
	
	gameLogFile : () => {
		if ( serveIPC.storeSet.get('game_log_auto') ) {
			return path.join(path.dirname(prefs.verGet('game_settings', prefs.ver())), 'log.txt')
		}
		return serveIPC.storeSet.get('game_log_file', null)
	},

	changeFilePath : (version, isGame = false) => {
		general.showFileDialog({
			defaultPath : isGame ?
				path.join(app.getPath('home'), `FarmingSimulator20${version}.exe`) :
				serveIPC.path.setFolder.replace(/FarmingSimulator20\d\d/, `FarmingSimulator20${version}`),
			extraFilter : isGame ?
				{ name : `FarmingSimulator20${version}.exe`, extensions : ['exe'] } :
				{ name : 'gameSettings.xml', extensions : ['xml'] },
			isFolder : false,

			callback : (result) => {
				if ( isGame ) {
					prefs.verSet('game_path', result.filePaths[0], version)
				} else {
					prefs.verSet('game_settings', result.filePaths[0], version)
				}

				gameSet.read()
				serveIPC.refFunc.refreshClientModList()
				serveIPC.windowLib.sendToValidWindow(
					'main',
					'settings:invalidate'
				)
			},
		})
	},
	changeGameVersion : (newVersion) => {
		serveIPC.storeSet.set('game_version', newVersion)
		serveIPC.windowLib.populateContextIcons()
		serveIPC.windowLib.trayContextMenu()
		gameSet.read()
		gameSet.setGameLog(false)
		serveIPC.windowLib.refreshL10n()
		serveIPC.refFunc.refreshClientModList()
	},
	setNamed : (name, value) => {
		if ( name.startsWith('dev_mode') ) {
			gameSet.gameXML(prefs.unVerKey(name), value)
		} else if ( name.startsWith('game_path') ) {
			prefs.verSet('game_path', value, prefs.unVerKey(name))
		} else if ( name.startsWith('game_settings') ) {
			prefs.verSet('game_settings', value, prefs.unVerKey(name))
		} else if ( name.startsWith('game_enabled') ) {
			prefs.verSet('game_enabled', value, prefs.unVerKey(name))
		} else {
			switch ( name ) {
				case 'game_version' :
					serveIPC.storeSet.set(name, value)
					serveIPC.compareMap.clear()
					serveIPC.windowLib.closeAllSubWin()
					serveIPC.windowLib.closeAllMultiWin()
					break
				case 'show_tooltips':
					serveIPC.storeSet.set(name, value)
					serveIPC.windowLib.refreshL10n()
					break
				case 'font_size':
					serveIPC.storeSet.set(name, parseFloat(value))
					serveIPC.windowLib.fontUpdater()
					break
				case 'poll_game':
					serveIPC.storeSet.set(name, value)
					serveIPC.isGamePolling = value
					break
				case 'lock_lang':
					serveIPC.storeSet.set('force_lang', serveIPC.l10n.currentLocale)
					// falls through
				default :
					serveIPC.storeSet.set(name, value)
					break
			}
		}
	},
}

// MARK: GAME SET
const gameSet = {
	isInit : false,
	log    : null,

	init : () => {
		if ( ! gameSet.isInit ) {
			gameSet.log    = serveIPC.log.group('game-settings')
			gameSet.isInit = true
		}
	},

	_getXMLDoc : ( filename, ver ) => {
		const XMLParser = new fxml.XMLParser({
			commentPropName    : '#comment',
			ignoreAttributes   : false,
			numberParseOptions : { leadingZeros : true, hex : true, skipLike : /\d\.\d{6}/ },
		})
	
		try {
			return XMLParser.parse(fs.readFileSync(filename, 'utf8'))
		} catch (err) {
			gameSet.log.danger(`FS-${ver}`, 'Could not read XML file', filename, err)
			serveIPC.isPrefWrong = true
			return null
		}
	},
	/* eslint-disable-next-line complexity */
	_parse_xml : (XMLDoc) => {
		return {
			password   : XMLDoc.gameSettings?.joinGame?.['@_password'] ?? '',
			server     : XMLDoc.gameSettings?.joinGame?.['@_serverName'] ?? '',
			unit_acre  : XMLDoc.gameSettings?.units?.acre ?? false,
			unit_mile  : XMLDoc.gameSettings?.units?.miles ?? false,
			unit_money : XMLDoc.gameSettings?.units?.money ?? 0,
			unit_temp  : XMLDoc.gameSettings?.units?.fahrenheit ?? false,
			username   : XMLDoc.gameSettings?.onlinePresenceName ?? XMLDoc.gameSettings?.player?.name ?? '',
		}
	},
	_write : async (filename, inputXML, opts) => {
		let workingXML = inputXML
	
		if ( workingXML === null || typeof workingXML.gameSettings === 'undefined' ) {
			gameSet.log.danger('Could not write game settings (read failed)')
			serveIPC.isPrefWrong = true
			gameSet.read()
			serveIPC.refFunc.refreshClientModList()
			return false
		}
	
		serveIPC.loadWindow.open('set')
		serveIPC.loadWindow.noCount()
	
		workingXML.gameSettings.modsDirectoryOverride['@_active']    = ( opts.disable === false || opts.disable === null )
		workingXML.gameSettings.modsDirectoryOverride['@_directory'] = ( opts.newFolder !== null ) ? opts.newFolder : ''
	
		workingXML = gameSet._write_units(workingXML, opts)
		workingXML = gameSet._write_mp(workingXML, opts)
	
		const builder    = new fxml.XMLBuilder({
			commentPropName           : '#comment',
			format                    : true,
			ignoreAttributes          : false,
			indentBy                  : '    ',
			suppressBooleanAttributes : false,
			suppressEmptyNode         : true,
		})
	
		try {
			let outputXML = builder.build(workingXML)
	
			outputXML = outputXML.replace('<ingameMapFruitFilter/>', '<ingameMapFruitFilter></ingameMapFruitFilter>')
	
			fs.writeFileSync(filename, outputXML)
		} catch (err) {
			gameSet.log.danger('Could not write game settings', err)
			serveIPC.isPrefWrong = true
		} finally {
			gameSet.read()
			serveIPC.refFunc.refreshClientModList()
		}
		return true
	},
	_write_mp : (xml, opts) => {
		if ( opts.version === 25 || opts.version === 22 || opts.version === 19 ) {
			xml.gameSettings.joinGame ??= {}
	
			if ( opts.userName !== null && ( opts.version === 22 || opts.version === 25 ) ) { xml.gameSettings.onlinePresenceName = opts.userName }
			if ( opts.userName !== null && opts.version === 19 ) { xml.gameSettings.player.name = opts.userName }
			if ( opts.password !== null ) { xml.gameSettings.joinGame['@_password'] = opts.password }
			if ( opts.serverName !== null ) { xml.gameSettings.joinGame['@_serverName'] = opts.serverName }
		}
		return xml
	},
	_write_units : (xml, opts) => {
		if ( opts.version === 22 || opts.version === 25 ) {
			if ( opts.unit_acre !== null )  { xml.gameSettings.units.acre = opts.unit_acre }
			if ( opts.unit_miles !== null ) { xml.gameSettings.units.miles = opts.unit_miles }
			if ( opts.unit_money !== null ) { xml.gameSettings.units.money = opts.unit_money }
			if ( opts.unit_temp !== null )  { xml.gameSettings.units.fahrenheit = opts.unit_temp }
		}
		return xml
	},

	change : async (CKey) => {
		if ( CKey === null ) { return gameSet.disable() }

		const currentVersion = serveIPC.storeNote.get(`${CKey}.notes_version`, 22)
		const filename       = prefs.verGet('game_settings', currentVersion)

		return gameSet._write(
			filename,
			gameSet._getXMLDoc(filename, currentVersion),
			{
				disable    : false,
				newFolder  : serveIPC.modCollect.mapCollectionToFolder(CKey),
				password   : serveIPC.storeNote.get(`${CKey}.notes_password`, null),
				serverName : serveIPC.storeNote.get(`${CKey}.notes_server`, null),
				unit_acre  : serveIPC.storeNote.get(`${CKey}.notes_unit_acre`, null),
				unit_miles : serveIPC.storeNote.get(`${CKey}.notes_unit_miles`, null),
				unit_money : serveIPC.storeNote.get(`${CKey}.notes_unit_money`, null),
				unit_temp  : serveIPC.storeNote.get(`${CKey}.notes_unit_temp`, null),
				userName   : serveIPC.storeNote.get(`${CKey}.notes_username`, null),
				version    : currentVersion,
			}
		)
	},
	disable : async () => {
		const currentVersion = prefs.ver()
		const filename       = prefs.verGet('game_settings', currentVersion)

		return gameSet._write(
			filename,
			gameSet._getXMLDoc(filename, currentVersion),
			{
				disable    : true,
				newFolder  : null,
				password   : null,
				serverName : null,
				unit_acre  : null,
				unit_miles : null,
				unit_money : null,
				unit_temp  : null,
				userName   : null,
				version    : currentVersion,
			}
		)
	},
	read_broken : (version, backName, origName, backExist) => {
		gameSet.log.warning('gameSettings.xml is empty - trying to fix')
		const fixGameXML = dialog.showMessageBoxSync(serveIPC.windowLib.win.main, {
			cancelId  : 1,
			defaultId : 1,
			message   : backExist ? serveIPC.__('bad_game_set_xml_message_back') : serveIPC.__('bad_game_set_xml_message_no_back'),
			title     : `${serveIPC.__('bad_game_set_xml_title')} ${version}`,
			type      : 'question',
		
			buttons : [
				backExist ? serveIPC.__('bad_game_xml_restore') : serveIPC.__('bad_game_xml_delete'),
				serveIPC.__('bad_game_xml_nothing'),
			],
		})

		switch (fixGameXML) {
			case 0 : {
				if ( backExist ) { // restore backup
					try {
						fs.copyFileSync(backName, origName)
						general.toggleFolderDirty(true)
					} catch {
						gameSet.log.warning('gameSettings.xml is empty - backup restore failed!')
						serveIPC.isPrefWrong = true
					}
				} else {
					fs.rmSync(origName)
				}
				break
			}
			default: // do nothing
				break
		}
	},

	read : ( newCollectKey = null ) => {
		gameSet.init()

		// Version must be the one of the newFolder *or* the current
		const currentVersion = ( newCollectKey === null ) ?
			prefs.ver() :
			serveIPC.storeNote.get(`${serveIPC.modCollect.mapFolderToCollection(newCollectKey)}.notes_version`, 22)

		const filename = prefs.verGet('game_settings', currentVersion)
		const XMLDoc   = gameSet._getXMLDoc(filename, currentVersion)

		const backupFileName = path.join(app.getPath('userData'), `gameSettings_${currentVersion}_xml.bak`)
		const backupExists   = fs.existsSync(backupFileName)

		if ( XMLDoc !== null && Object.keys(XMLDoc).length === 0 ) {
			gameSet.read_broken(currentVersion, backupFileName, filename, backupExists)
			return
		}

		try {
			serveIPC.gameSetOverride.active = XMLDoc.gameSettings.modsDirectoryOverride['@_active'] === 'true'
			serveIPC.gameSetOverride.folder = XMLDoc.gameSettings.modsDirectoryOverride['@_directory']
			serveIPC.gameSetOverride.xml    = gameSet._parse_xml(XMLDoc)
			serveIPC.gameSetOverride.index  = ( !serveIPC.gameSetOverride.active ) ? '0' : serveIPC.modCollect.mapFolderToCollection(serveIPC.gameSetOverride.folder) || '999'

			try {
				fs.copyFileSync(filename, backupFileName)
			} catch {
				gameSet.log.warning('gameSettings.xml - backup create/update failed!')
			}
		} catch (err) {
			gameSet.log.danger(`FS-${currentVersion}`, 'Could not parse game settings', err)
			serveIPC.isPrefWrong = true
		}
	},

	gameXML_broken : (version, backName, origName, backExist) => {
		gameSet.log.warning('game.xml is empty - trying to fix')
		const fixGameXML = dialog.showMessageBoxSync(serveIPC.windowLib.win.main, {
			cancelId  : 1,
			defaultId : 1,
			message   : backExist ? serveIPC.__('bad_game_xml_message_back') : serveIPC.__('bad_game_xml_message_no_back'),
			title     : `${serveIPC.__('bad_game_xml_title')} ${version}`,
			type      : 'question',
		
			buttons : [
				backExist ? serveIPC.__('bad_game_xml_restore') : serveIPC.__('bad_game_xml_delete'),
				serveIPC.__('bad_game_xml_nothing'),
			],
		})

		switch (fixGameXML) {
			case 0 : {
				if ( backExist ) { // restore backup
					try {
						fs.copyFileSync(backName, origName)
						general.toggleFolderDirty(true)
					} catch {
						gameSet.log.warning('game.xml is empty - backup restore failed!')
						serveIPC.isPrefWrong = true
					}
				} else {
					fs.rmSync(origName)
				}
				break
			}
			default: // do nothing
				break
		}
	},

	gameXML : (version = 22, setDevMode = null) => {
		const gameEnabledValue    = serveIPC.storeSet.get(`game_enabled_${version}`)
		const thisGameSettingsXML = prefs.verGet('game_settings', version)
		const gameXMLFile         = thisGameSettingsXML.replace('gameSettings.xml', 'game.xml')
		const backupFileName      = path.join(app.getPath('userData'), `game_${version}_xml.bak`)
		const backupExists        = fs.existsSync(backupFileName)
	
		if ( !gameEnabledValue ) { return }
	
		const XMLDoc = gameSet._getXMLDoc(gameXMLFile, version)

		if ( XMLDoc !== null && Object.keys(XMLDoc).length === 0) {
			gameSet.gameXML_broken(version, backupFileName, gameXMLFile, backupExists)
			return
		}

		try {
			if ( XMLDoc !== null && Object.keys(XMLDoc).length !== 0 ) {
				serveIPC.devControls[version] = XMLDoc.game.development.controls
				// Good version, we should create a backup (only if we're not altering it)
				if ( setDevMode === null ) {
					try {
						fs.copyFileSync(gameXMLFile, backupFileName)
					} catch {
						gameSet.log.warning('game.xml - backup create/update failed!')
					}
				}
			}
			
			if ( setDevMode !== null && XMLDoc !== null && Object.keys(XMLDoc).length !== 0 ) {
				XMLDoc.game.development.controls = setDevMode
		
				const builder    = new fxml.XMLBuilder({
					commentPropName           : '#comment',
					format                    : true,
					ignoreAttributes          : false,
					indentBy                  : '    ',
					suppressBooleanAttributes : false,
					suppressEmptyNode         : true,
				})
		
				try {
					// Good version saved, we should update/create a backup
					fs.writeFileSync(gameXMLFile, builder.build(XMLDoc))
					fs.writeFileSync(backupFileName, builder.build(XMLDoc))
				} catch (err) {
					gameSet.log.danger('Could not write game xml', err)
					serveIPC.isPrefWrong = true
				}
		
				gameSet.gameXML(version)
			}
		} catch (err) {
			gameSet.log.danger('Could not read game xml', err)
			serveIPC.isPrefWrong = true
		}
	},

	setGameLog : (newPath = false) => {
		if ( newPath !== false && fs.existsSync(newPath) ) {
			serveIPC.storeSet.set('game_log_file', newPath)
			serveIPC.storeSet.set('game_log_auto', false)
			return
		}
		serveIPC.storeSet.set('game_log_file', null)
		serveIPC.storeSet.set('game_log_auto', true)
	},
	streamGameLog : async () => {
		const thisGameLog = prefs.gameLogFile()

		if ( thisGameLog === null || !fs.existsSync(thisGameLog) ) {
			serveIPC.log.warning('game-log', 'Invalid game log', thisGameLog)
			return ''
		}

		serveIPC.log.debug('game-log', 'Reading game log', thisGameLog)

		return fsPromise.readFile(thisGameLog, { encoding : 'utf-8', flag : 'r'} ).catch((err) => {
			serveIPC.log.warning('game-log', 'Failed log read', thisGameLog, err)
		})
	},
	verList : () => [
		['25', '2025'],
		['22', '2022'],
		['19', '2019'],
		['17', '2017'],
		['15', '2015'],
		['13', '2013'],
	],
}

// MARK: FILE OPS

const file = {
	isInit : false,
	log    : null,

	init : () => {
		if ( ! file.isInit ) {
			file.log    = serveIPC.log.group('file-operation')
			file.isInit = true
		}
	},
	process : async (operations) => {
		const promises = []
		const results  = []
	
		file.init()
		general.toggleFolderDirty()
	
		for ( const operation of operations ) {
			operation.source_file = operation.source_rawPath ?? serveIPC.modCollect.mapColAndUUIDToFullPath(operation.source_collectKey, operation.source_modUUID)
			operation.dest_filename = path.basename(operation.source_file)
	
			if ( operation.type === 'copy'  || operation.type === 'favs' ) {
				promises.push(file._copy(operation).then((copyResult) => {
					results.push(...copyResult)
				}))
			} else if ( operation.type === 'move' ) {
				promises.push(file._move(operation).then((moveResult) => {
					results.push(...moveResult)
				}))
			} else if ( operation.type === 'delete' ) {
				promises.push(file._delete(operation).then((deleteResult) => {
					results.push(deleteResult)
				}))
			} else if ( operation.type === 'unzip' ) {
				promises.push(file._unzip(operation).then((unzipResult) => {
					results.push(unzipResult)
				}))
			}
		}
		return Promise.allSettled(promises).then(() => results)
	},

	_copy : async (obj) => {
		const promises = []
		const results  = []

		for ( const thisDest of obj.destinations ) {
			const destFile = path.join(
				serveIPC.modCollect.mapCollectionToFolder(thisDest),
				obj.dest_filename
			)

			promises.push(fsPromise.cp(obj.source_file, destFile, { recursive : true, force : true }).then(() => {
				file.log.info('Copy succeed', obj.source_file, destFile)
				results.push(file._result_ok('copy', obj.source_file, destFile))
			}).catch((err) => {
				file.log.info('Copy failed', destFile, err.message)
				results.push(file._result_fail('copy', obj.source_file, destFile))
			}))
		}
		return Promise.allSettled(promises).then(() => results)
	},
	_delete : async (obj) => {
		file.log.info('Trashing', obj.source_file)

		return shell.trashItem(obj.source_file).then(() => {
			file.log.info('Delete succeed', obj.source_file)
			return file._result_ok('delete', obj.source_file)
		}).catch((err) => {
			file.log.info('Delete failed', obj.source_file, err.message)
			return file._result_fail('delete', obj.source_file)
		})
	},
	_move : async (obj) => {
		const results = []
		file.log.info('Move', obj.source_file)

		return file._copy(obj).then(async (copyResult) => {

			results.push(...copyResult)

			return fsPromise.rm(obj.source_file, { recursive : true, force : true }).then(() => {
				file.log.info('Removing original', obj.source_file)
				results.push(file._result_ok('delete', obj.source_file))
			}).catch((err) => {
				file.log.info('Delete failed', obj.source_file, err.message)
				results.push(file._result_fail('delete', obj.source_file))
			})

		}).catch(() => {
			file.log.info('One or more copies failed')
		}).finally(() => {
			return results
		})
	},
	_result : (status, type, source = null, destination = null) => ({
		dest   : destination,
		source : source,
		status : status,
		type   : type,
	}),
	_result_fail : (type, source = null, destination = null) => file._result(false, type, source, destination),
	_result_ok   : (type, source = null, destination = null) => file._result(true, type, source, destination),
	_unzip       : async(obj) => {
		const destFolder = serveIPC.modCollect.mapCollectionToFolder(obj.destinations[0])

		return new Promise((resolve, reject) => {
			const extract = unzip.Extract({ path : destFolder })

			extract.on('error', (err) => { reject(err) })

			fs.createReadStream(obj.source_file)
				.pipe(extract)
				.on('error', (err) => { reject(err) })
				.on('close', () => { resolve(true) })
		}).then(() => {
			file.log.info('Unzip succeed', obj.source_file, destFolder)
			return file._result_ok('unzip', obj.source_file)
		}).catch((err) => {
			file.log.danger('Import unzip failed', destFolder, err)
			return file._result_fail('unzip', obj.source_file, destFolder)
		})
	},
}


// MARK: SAVEMANAGE
const saveManage = {
	isInit : false,
	log    : null,

	init : () => {
		if ( ! saveManage.isInit ) {
			saveManage.log    = serveIPC.log.group('save-manager')
			saveManage.isInit = true
		}
	},

	delete : (fullPath) => {
		saveManage.init()
		try {
			saveManage.log.info('Delete Existing Save', fullPath)
			fs.rmSync(fullPath, { recursive : true })
		} catch (err) {
			saveManage.log.warning('Save Remove Failed', err)
		}
		saveManage.refresh()
	},
	export : (fullPath) => {
		saveManage.init()
		dialog.showSaveDialog(serveIPC.windowLib.win.main, {
			defaultPath : app.getPath('desktop'),
			filters     : [
				{ name : 'ZIP', extensions : ['zip'] },
			],
		}).then(async (result) => {
			if ( result.canceled ) {
				saveManage.log.debug('Export ZIP Cancelled')
			} else {
				try {
					const zipOutput  = fs.createWriteStream(result.filePath)
					const zipArchive = makeZip('zip', {
						zlib : { level : 6 },
					})
					
					zipOutput.on('close', () => {
						saveManage.log.info('ZIP file created', result.filePath)
						app.addRecentDocument(result.filePath)
					})

					zipArchive.on('error', (err) => {
						saveManage.log.warning('Could not create zip file', err)
						setTimeout(() => {
							serveIPC.windowLib.doDialogBox('main', { type : 'warning', messageL10n : 'save_zip_failed' })
						}, 1500)
					})

					zipArchive.on('warning', (err) => {
						saveManage.log.warning('Problem with ZIP file', err)
					})

					zipArchive.on('entry', (entry) => {
						saveManage.log.info('Added file to ZIP', entry.name)
					})

					zipArchive.pipe(zipOutput)

					zipArchive.directory(fullPath, false)

					zipArchive.finalize()

				} catch (err) {
					saveManage.log.warning(`Could not create zip file : ${err}`)
					setTimeout(() => {
						serveIPC.windowLib.doDialogBox('main', { type : 'warning', messageL10n : 'save_zip_failed' })
					}, 1500)
				}
			}
		}).catch((err) => {
			saveManage.log.warning(`Could not create zip file : ${err}`)
		})
	},
	refresh : () => {
		saveManage.init()
		const thisSaveManage = new saveGameManager(prefs.verGet('game_settings', prefs.ver()))

		thisSaveManage.getInfo().then((results) => {
			serveIPC.windowLib.createNamedWindow('save_manage', { saveInfo : results } )
		})
	},
	restore : (fullPath, newSlot) => {
		saveManage.init()
		try {
			const newSlotFull = path.join(path.dirname(prefs.verGet('game_settings', prefs.ver())), `savegame${newSlot}`)
	
			if ( fs.existsSync(newSlotFull) ) {
				saveManage.log.info('Delete Existing Save First', newSlotFull)
				fs.rmSync(newSlotFull, { recursive : true })
			}
	
			saveManage.log.info(`Restoring Save : ${fullPath} -> ${newSlot}`)
			fs.cpSync(fullPath, newSlotFull, { recursive : true })
		} catch (err) {
			saveManage.log.warning('Save Restore Failed', err)
		}
		saveManage.refresh()
	},

	doImport : (fullPath, newSlot) => {
		saveManage.init()
		const newSlotFull = path.join(path.dirname(prefs.verGet('game_settings', prefs.ver())), `savegame${newSlot}`)
		try {
			if ( fs.existsSync(newSlotFull) ) {
				saveManage.log.info('Delete Existing Save First', newSlotFull)
				fs.rmSync(newSlotFull, { recursive : true })
			}
	
			saveManage.log.info(`Importing Save : ${fullPath} -> ${newSlot}`, newSlotFull)
	
			fs.mkdirSync(newSlotFull)
	
			fs.createReadStream(fullPath)
				.pipe(unzip.Parse())
				.on('error', (err) => {
					saveManage.log.warning('Import unzip failed', err)
				})
				.on('entry', (entry) => {
					if ( entry.type === 'File' ) {
						entry.pipe(fs.createWriteStream(path.join(newSlotFull, entry.path)))
					} else {
						entry.autodrain()
					}
				})
				.on('end', () => {
					saveManage.log.info('Import unzipping complete')
					saveManage.refresh()
				})
		} catch (err) {
			saveManage.log.warning('Save Restore Failed', err)
			saveManage.refresh()
		}
	},
	getImport : () => {
		saveManage.init()

		const options = {
			properties  : ['openFile'],
			defaultPath : app.getPath('home'),
			filters     : [{ name : 'ZIP Files', extensions : ['zip'] }],
		}
	
		dialog.showOpenDialog(serveIPC.windowLib.win.save_manage, options).then((result) => {
			if ( !result.canceled ) {
				new saveFileChecker(result.filePaths[0], false).getInfo().then((results) => {
					if ( results.errorList.length === 0 ) {
						serveIPC.windowLib.sendToValidWindow('save_manage', 'savemanage:import', result.filePaths[0])
					} else {
						serveIPC.windowLib.doDialogBox('save_manage', { type : 'warning', titleL10n : 'load_save_import_title', messageL10n : 'load_save_import_failed' })
						saveManage.log.danger('Invalid Save File')
					}
				})
			}
		}).catch((err) => {
			saveManage.log.danger('Could not read specified file', err)
		})
	},
}

// MARK: GAME LAUNCH
const gameLauncher = () => {
	const launchLog      = serveIPC.log.group('game-launcher')
	const currentVersion = prefs.ver()
	const gameArgs       = prefs.verGet('game_args', currentVersion)
	const progPath       = prefs.verGet('game_path', currentVersion)

	if ( progPath !== '' && fs.existsSync(progPath) ) {
		serveIPC.loadWindow.open('launch')
		serveIPC.loadWindow.noCount()
		serveIPC.loadWindow.hide(3500)

		try {
			const child = require('node:child_process').spawn(progPath, gameArgs.split(' '), { detached : true, stdio : ['ignore', 'ignore', 'ignore'] })

			child.on('error', (err) => { launchLog.danger('Game launch failed', err) })
			child.unref()
		} catch (err) {
			launchLog.danger('Game launch failed', err)
		}
	} else {
		const dialogOpts = {
			type    : 'info',
			title   : serveIPC.__('launcher_error_title'),
			message : serveIPC.__('launcher_error_message'),
		}
		dialog.showMessageBox(null, dialogOpts)
		launchLog.danger('Game path not set or invalid!')
	}
}

const inputManage = {
	isInit   : false,
	log      : null,
	savePath : null,

	init : () => {
		if ( ! inputManage.isInit ) {
			inputManage.log      = serveIPC.log.group('input-manager')
			inputManage.savePath = path.join(app.getPath('userData'), 'inputSets')
			inputManage.isInit   = true

			if ( ! fs.existsSync(inputManage.savePath) ) {
				fs.mkdirSync(inputManage.savePath)
			}
		}
	},

	list : () => {
		inputManage.init()
		const fullList = []
		for ( const version of [19, 22, 25] ) {
			if ( prefs.verGet('game_enabled', version ) ) {
				const thisFile = path.join(path.dirname(prefs.verGet('game_settings', version)), 'inputBinding.xml')
				if ( fs.existsSync(thisFile) ) {
					inputManage.log.debug('Found active binding file', thisFile)
					fullList.push({
						date    : fs.statSync(thisFile).mtime,
						file    : path.basename(thisFile),
						path    : thisFile,
						type    : 'active',
						version : version,
					})
				}
			}
		}
		if ( fs.existsSync(inputManage.savePath) ) {
			for ( const thisFile of fs.readdirSync(inputManage.savePath) ) {
				if ( path.extname(thisFile) === '.xml' ) {
					inputManage.log.debug('Found backup binding file', thisFile)
					fullList.push({
						date    : fs.statSync(path.join(inputManage.savePath, thisFile)).mtime,
						file    : thisFile,
						path    : path.join(inputManage.savePath, thisFile),
						type    : 'backup',
						version :  /_fs(\d\d)/.exec(thisFile)?.slice(1) | 0,
					})
				}
			}
		}
		return fullList
	},

	load : async (src) => {
		inputManage.log.info('Attempting to parse', src)
		const binds = new inputBinds(src)
		return binds.getInfo()
	},

	delete : async (src) => {
		inputManage.log.info('Attempting to delete', src)
		return fsPromise.rm(src).then(() => {
			return inputManage.list()
		}).catch((err) => {
			inputManage.log.warning('Delete failed!', err)
		})
	},

	copy : async (src, destShortName) => {
		inputManage.log.info('Attempting to copy', src, destShortName)
		return fsPromise.copyFile(src, path.join(inputManage.savePath, destShortName)).then(() => {
			return inputManage.list()
		}).catch((err) => {
			inputManage.log.warning('Copy failed!', err)
		})
	},

	restore : async (src, destVer) => {
		const thisFile = path.join(path.dirname(prefs.verGet('game_settings', destVer)), 'inputBinding.xml')
		inputManage.log.info('Attempting to restore', src, thisFile)
		return fsPromise.copyFile(src, thisFile).then(() => {
			return inputManage.list()
		}).catch((err) => {
			inputManage.log.warning('Restore failed!', err)
		})
	},
}

module.exports.funcLib = {
	autoUpdater       : autoUpdater,
	commonSend        : commonSend,
	discord           : discord,
	fileOperation     : file,
	gameLauncher      : gameLauncher,
	gameSet           : gameSet,
	general           : general,
	inputManage       : inputManage,
	menu              : menu,
	modHub            : modHub,
	prefs             : prefs,
	processor         : processor,
	saveManage        : saveManage,
	wizard            : wizard,
}