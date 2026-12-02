// Deliberately small, version-locked integration points. These are applied to a
// generated, self-host-only COPY of expo-updates, never to shared node_modules.
// Every replacement must match exactly once (or its explicit expected count).
const android = 'android/src/main/java/expo/modules/updates/';
const ios = 'ios/EXUpdates/';
const journal = 'expo.modules.updates.AIbertOtaJournal';

function patches() {
  return [
    [android + 'UpdatesController.kt',
      '    val updatesConfiguration: UpdatesConfiguration? = overrideConfiguration ?: run {',
      '    try { overrideConfiguration = AIbertOtaJournal.prepare(context) } catch (error: Exception) {\n' +
      '      logger.warn("Invalid self-host OTA native configuration")\n' +
      '      singletonInstance = DisabledUpdatesController(context, error)\n      return\n    }\n\n' +
      '    val updatesConfiguration: UpdatesConfiguration? = overrideConfiguration ?: run {'],
    [android + 'UpdatesModule.kt', '    Name("ExpoUpdates")',
      '    Name("ExpoUpdates")\n\n' +
      '    Function("aibertSelfHostOtaCapabilities") { AIbertOtaJournal.capabilities() }\n' +
      '    Function("aibertBeginSelfHostOtaRequest") { channel: String -> AIbertOtaJournal.begin(channel) }\n' +
      '    Function("aibertFinishSelfHostOtaRequest") { token: String -> AIbertOtaJournal.finish(token) }'],
    [android + 'EnabledUpdatesController.kt',
      '  override fun setUpdateRequestHeadersOverride(requestHeaders: Map<String, String>?) {',
      '  override fun setUpdateRequestHeadersOverride(requestHeaders: Map<String, String>?) {\n' +
      '    AIbertOtaJournal.validateHeaders(requestHeaders)'],
    [android + 'loader/LoaderTask.kt',
      '      val launchableUpdate = launcher.getLaunchableUpdate(database)\n      val manifestFilters = ManifestMetadata.getManifestFilters(database, configuration)\n' +
      '      if (selectionPolicy.shouldLoadNewUpdate(\n          embeddedUpdate,\n          launchableUpdate,\n          manifestFilters\n        )\n      ) {',
      '      ' + journal + '.observeEmbedded(embeddedUpdate)\n' +
      '      // Register this signed binary even when old channel filters disagree.\n' +
      '      // Existing rows are reused by EmbeddedLoader; remote policy is unchanged.\n' +
      '      if (configuration.hasEmbeddedUpdate) {'],
    [android + 'procedures/FetchUpdateProcedure.kt',
      '    if (didRollBackToEmbedded) {',
      '    if (didRollBackToEmbedded) {\n      ' + journal + '.rolledBackToEmbedded()'],
    [android + 'procedures/FetchUpdateProcedure.kt',
      '        procedureContext.processStateEvent(UpdatesStateEvent.DownloadCompleteWithUpdate(availableUpdate.manifest))',
      '        val aibertStoredUpdate = checkNotNull(databaseHolder.database.updateDao().loadUpdateWithId(availableUpdate.id))\n' +
      '        ' + journal + '.downloaded(aibertStoredUpdate, updatesConfiguration)\n' +
      '        procedureContext.processStateEvent(UpdatesStateEvent.DownloadCompleteWithUpdate(availableUpdate.manifest))'],
    [android + 'selectionpolicy/LauncherSelectionPolicyFilterAware.kt',
      '  ): UpdateEntity? =\n    updates',
      '  ): UpdateEntity? {\n    ' + journal + '.select(updates, config)?.let { return it.update }\n    return updates'],
    [android + 'selectionpolicy/LauncherSelectionPolicyFilterAware.kt',
      '      .maxByOrNull { it.commitTime }\n}',
      '      .maxByOrNull { it.commitTime }\n  }\n}'],
    [android + 'selectionpolicy/ReaperSelectionPolicyFilterAware.kt',
      '    return updatesToDelete.filter { it.status != UpdateStatus.EMBEDDED }',
      '    return updatesToDelete.filter { it.status != UpdateStatus.EMBEDDED && !' + journal + '.pinned(it.id) }'],
    [android + 'launcher/DatabaseLauncher.kt',
      '  suspend fun launch(database: UpdatesDatabase) {',
      '  suspend fun launch(database: UpdatesDatabase) {\n' +
      '    try {\n      launchOnce(database)\n' +
      '    } catch (error: kotlinx.coroutines.CancellationException) {\n      throw error\n' +
      '    } catch (error: Exception) {\n' +
      '      if (!' + journal + '.failed(launchedUpdate)) throw error\n' +
      '      hasLaunched = false\n      launchAssetException = null\n      localAssetFiles = null\n' +
      '      launchAssetFile = null\n      launchOnce(database)\n    }\n  }\n\n' +
      '  private suspend fun launchOnce(database: UpdatesDatabase) {'],
    [android + 'launcher/DatabaseLauncher.kt',
      '    database.updateDao().markUpdateAccessed(launchedUpdate!!)',
      '    ' + journal + '.selected(launchedUpdate!!)\n    database.updateDao().markUpdateAccessed(launchedUpdate!!)'],
    [android + 'procedures/StartupProcedure.kt',
      '  private val errorRecovery = ErrorRecovery(logger)',
      '  private var errorRecovery = ErrorRecovery(logger)'],
    [android + 'procedures/StartupProcedure.kt',
      '  fun setLauncher(launcher: Launcher) {\n    this.launcher = launcher\n  }',
      '  fun setLauncher(launcher: Launcher) {\n' +
      '    errorRecovery = errorRecovery.aibertReplacement()\n' +
      '    this.launcher = launcher\n    initializeErrorRecovery()\n' +
      '    errorRecovery.aibertResumeMonitoring()\n  }'],
    [android + 'errorrecovery/ErrorRecoveryHandler.kt',
      '  private val pipeline = arrayListOf(',
      '  private val aibertEpochLock = Any()\n  private var aibertActive = true\n' +
      '  override fun dispatchMessage(msg: Message) {\n' +
      '    synchronized(aibertEpochLock) { if (aibertActive) super.dispatchMessage(msg) }\n  }\n' +
      '  internal fun aibertRetire() {\n' +
      '    synchronized(aibertEpochLock) { aibertActive = false; removeCallbacksAndMessages(null) }\n  }\n\n' +
      '  private val pipeline = arrayListOf('],
    [android + 'errorrecovery/ErrorRecovery.kt',
      '  private var shouldHandleReactInstanceException = false',
      '  private var shouldHandleReactInstanceException = false\n' +
      '  private var aibertDevSupportManager: DevSupportManager? = null\n' +
      '  internal fun aibertReplacement(): ErrorRecovery {\n' +
      '    unregisterContentAppearedListener()\n    unregisterErrorHandler()\n' +
      '    if (::handler.isInitialized) {\n' +
      '      (handler as ErrorRecoveryHandler).aibertRetire()\n      handlerThread.quitSafely()\n    }\n' +
      '    return ErrorRecovery(logger).also { it.aibertDevSupportManager = aibertDevSupportManager }\n  }\n' +
      '  internal fun aibertResumeMonitoring() { aibertDevSupportManager?.let { startMonitoring(it) } }'],
    [android + 'errorrecovery/ErrorRecovery.kt',
      '  fun startMonitoring(devSupportManager: DevSupportManager) {',
      '  fun startMonitoring(devSupportManager: DevSupportManager) {\n' +
      '    aibertDevSupportManager = devSupportManager\n    unregisterContentAppearedListener()'],
    [android + 'procedures/StartupProcedure.kt',
      '      override fun markFailedLaunchForLaunchedUpdate() {\n        if (emergencyLaunchException != null) {\n          return\n        }',
      '      override fun markFailedLaunchForLaunchedUpdate() {\n        if (emergencyLaunchException != null) {\n          return\n        }\n' +
      '        ' + journal + '.failed(launchedUpdate)'],
    [android + 'procedures/StartupProcedure.kt',
      '      override fun markSuccessfulLaunchForLaunchedUpdate() {\n        if (emergencyLaunchException != null) {\n          return\n        }',
      '      override fun markSuccessfulLaunchForLaunchedUpdate() {\n        if (emergencyLaunchException != null) {\n          return\n        }\n' +
      '        launchedUpdate?.let { ' + journal + '.confirmed(it) }'],

    [ios + 'UpdatesConfig.swift',
      '  public static func configWithExpoPlist(mergingOtherDictionary: [String: Any]?) throws -> UpdatesConfig {',
      '  internal static func aibertEmbeddedConfiguration() throws -> UpdatesConfig {\n' +
      '    let dictionary = try configDictionaryWithExpoPlist(mergingOtherDictionary: nil)\n' +
      '    return try config(fromDictionary: dictionary, configOverride: nil)\n  }\n\n' +
      '  public static func configWithExpoPlist(mergingOtherDictionary: [String: Any]?) throws -> UpdatesConfig {'],
    [ios + 'AppController.swift',
      '    let config = _overrideConfig != nil ? _overrideConfig : {',
      '    do { _overrideConfig = try AIbertOtaJournal.prepare() } catch {\n' +
      '      UpdatesLogger().warn(message: "Invalid self-host OTA native configuration")\n' +
      '      _sharedInstance = DisabledAppController(error: UpdatesError.appControllerInitializationError(cause: error))\n      return\n    }\n\n' +
      '    let config = _overrideConfig != nil ? _overrideConfig : {'],
    [ios + 'UpdatesModule.swift', '    Name("ExpoUpdates")',
      '    Name("ExpoUpdates")\n\n' +
      '    Function("aibertSelfHostOtaCapabilities") { AIbertOtaJournal.capabilities() }\n' +
      '    Function("aibertBeginSelfHostOtaRequest") { (channel: String) throws -> String in try AIbertOtaJournal.begin(channel) }\n' +
      '    Function("aibertFinishSelfHostOtaRequest") { (token: String) throws in try AIbertOtaJournal.finish(token) }'],
    [ios + 'EnabledAppController.swift',
      '  public func setUpdateRequestHeadersOverride(_ requestHeaders: [String: String]?) throws {',
      '  public func setUpdateRequestHeadersOverride(_ requestHeaders: [String: String]?) throws {\n' +
      '    try AIbertOtaJournal.validateHeaders(requestHeaders)'],
    [ios + 'AppLoader/AppLoaderTask.swift',
      '  func loadEmbeddedUpdate(withCompletion completion: @escaping () -> Void) {',
      '  func loadEmbeddedUpdate(withCompletion completion: @escaping () -> Void) {\n' +
      '    if let embedded = EmbeddedAppLoader.originalEmbeddedManifest(withConfig: config, database: database) {\n' +
      '      AIbertOtaJournal.observeEmbedded(embedded)\n    }'],
    [ios + 'AppLoader/AppLoaderTask.swift',
      '          if self.config.hasEmbeddedUpdate && self.selectionPolicy.shouldLoadNewUpdate(\n' +
      '            EmbeddedAppLoader.embeddedManifest(withConfig: self.config, database: self.database),\n' +
      '            withLaunchedUpdate: launchableUpdate,\n            filters: manifestFilters\n          ) {',
      '          // Register only this signed binary; stale OTA filters must not hide it.\n' +
      '          if self.config.hasEmbeddedUpdate {'],
    [ios + 'Procedures/FetchUpdateProcedure.swift',
      '        if didRollBackToEmbedded {',
      '        if didRollBackToEmbedded {\n' +
      '          do { try AIbertOtaJournal.rolledBackToEmbedded() } catch {\n' +
      '            self.successBlock(FetchUpdateResult.error(error: error))\n' +
      '            procedureContext.onComplete()\n            return\n          }'],
    [ios + 'Procedures/FetchUpdateProcedure.swift',
      '        if let update = updateToLaunch {\n          self.successBlock(FetchUpdateResult.success(manifest: update.manifest.rawManifestJSON()))',
      '        if let update = updateToLaunch {\n' +
      '          do {\n' +
      '            let stored = try self.database.databaseQueue.sync { try self.database.update(withId: update.updateId, config: self.config) }\n' +
      '            guard let stored else { throw NSError(domain: "AIbertSelfHostOTA", code: 2) }\n' +
      '            try AIbertOtaJournal.downloaded(stored, config: self.config)\n' +
      '          } catch {\n' +
      '            self.successBlock(FetchUpdateResult.error(error: error))\n' +
      '            procedureContext.processStateEvent(.downloadError(errorMessage: "Self-host OTA journal commit failed"))\n' +
      '            procedureContext.onComplete()\n            return\n          }\n' +
      '          self.successBlock(FetchUpdateResult.success(manifest: update.manifest.rawManifestJSON()))'],
    [ios + 'SelectionPolicy/LauncherSelectionPolicyFilterAware.swift',
      '  public func launchableUpdate(fromUpdates updates: [Update], filters: [String: Any]?) -> Update? {\n    return updates',
      '  public func launchableUpdate(fromUpdates updates: [Update], filters: [String: Any]?) -> Update? {\n' +
      '    if let choice = AIbertOtaJournal.select(updates, config: config) { return choice.update }\n    return updates'],
    [ios + 'SelectionPolicy/ReaperSelectionPolicyFilterAware.swift',
      '    return olderUpdates.filter { !olderUpdatesToKeep.contains($0) && $0.updateId != embeddedUpdateId }\n',
      '    return olderUpdates.filter { !olderUpdatesToKeep.contains($0) && $0.updateId != embeddedUpdateId && !AIbertOtaJournal.pinned($0.updateId) }\n'],
    [ios + 'Procedures/StartupProcedure.swift',
      '  private let errorRecovery: ErrorRecovery',
      '  private var errorRecovery: ErrorRecovery'],
    [ios + 'Procedures/StartupProcedure.swift',
      '  internal func setLauncher(_ launcher: AppLauncher) {\n    self.launcher = launcher\n  }',
      '  internal func setLauncher(_ launcher: AppLauncher) {\n' +
      '    errorRecovery.aibertRetire()\n    self.launcher = launcher\n' +
      '    errorRecovery = ErrorRecovery(logger: logger)\n    errorRecovery.delegate = self\n  }'],
    [ios + 'ErrorRecovery.swift',
      '  private var pipeline: [ErrorRecoveryTask]',
      '  private var aibertActive = true\n  private var aibertInstalledHandlers = false\n' +
      '  internal func aibertRetire() {\n' +
      '    unregisterObservers()\n    errorRecoveryQueue.sync {\n' +
      '      self.aibertActive = false\n' +
      '      if self.aibertInstalledHandlers { self.unsetRCTErrorHandlers() }\n' +
      '      self.delegate = nil\n    }\n  }\n\n' +
      '  private var pipeline: [ErrorRecoveryTask]'],
    [ios + 'ErrorRecovery.swift',
      '    errorRecoveryQueue.async {',
      '    errorRecoveryQueue.async {\n      guard self.aibertActive else { return }', 4],
    [ios + 'ErrorRecovery.swift',
      '      self.errorRecoveryQueue.async {',
      '      self.errorRecoveryQueue.async {\n        guard self.aibertActive else { return }'],
    [ios + 'ErrorRecovery.swift',
      '      errorRecoveryQueue.asyncAfter(deadline: DispatchTime.now() + .milliseconds(remoteLoadTimeout)) {',
      '      errorRecoveryQueue.asyncAfter(deadline: DispatchTime.now() + .milliseconds(remoteLoadTimeout)) {\n' +
      '        guard self.aibertActive else { return }'],
    [ios + 'ErrorRecovery.swift',
      '    errorRecoveryQueue.asyncAfter(deadline: DispatchTime.now() + .seconds(10)) {',
      '    errorRecoveryQueue.asyncAfter(deadline: DispatchTime.now() + .seconds(10)) {\n' +
      '      guard self.aibertActive else { return }'],
    [ios + 'ErrorRecovery.swift',
      '    delegate?.markSuccessfulLaunchForLaunchedUpdate()\n    errorRecoveryQueue.async {\n      guard self.aibertActive else { return }',
      '    errorRecoveryQueue.async {\n      guard self.aibertActive else { return }\n' +
      '      self.delegate?.markSuccessfulLaunchForLaunchedUpdate()'],
    [ios + 'ErrorRecovery.swift',
      '    if previousFatalErrorHandler != nil || previousFatalExceptionHandler != nil {\n      return\n    }',
      '    if aibertInstalledHandlers { return }\n    aibertInstalledHandlers = true'],
    [ios + 'ErrorRecovery.swift',
      '  private func unsetRCTErrorHandlers() {',
      '  private func unsetRCTErrorHandlers() {\n' +
      '    guard aibertInstalledHandlers else { return }\n    aibertInstalledHandlers = false'],
    [ios + 'Procedures/StartupProcedure.swift',
      '  func markFailedLaunchForLaunchedUpdate() {\n    if emergencyLaunchException != nil {\n      return\n    }',
      '  func markFailedLaunchForLaunchedUpdate() {\n    if emergencyLaunchException != nil {\n      return\n    }\n' +
      '    AIbertOtaJournal.failed(launchedUpdate())'],
    [ios + 'Procedures/StartupProcedure.swift',
      '  func markSuccessfulLaunchForLaunchedUpdate() {\n    if emergencyLaunchException != nil {\n      return\n    }',
      '  func markSuccessfulLaunchForLaunchedUpdate() {\n    if emergencyLaunchException != nil {\n      return\n    }\n' +
      '    if let update = launchedUpdate() { AIbertOtaJournal.confirmed(update) }'],
    [ios + 'AppLauncher/AppLauncherWithDatabase.swift',
      '    self.completion = completion\n',
      '    self.completion = { [weak self] error, success in\n' +
      '      guard let self else { completion(error, success); return }\n' +
      '      if !success && AIbertOtaJournal.failed(self.launchedUpdate) {\n' +
      '        self.completion = nil\n        self.launchedUpdate = nil\n        self.launchAssetUrl = nil\n' +
      '        self.launchAssetError = nil\n        self.assetFilesMap = nil\n        self.completedAssets = 0\n' +
      '        self.launchedFromEmbeddedBundle = false\n' +
      '        self.launchUpdate(withSelectionPolicy: selectionPolicy, completion: completion)\n' +
      '      } else { completion(error, success) }\n    }\n'],
    [ios + 'AppLauncher/AppLauncherWithDatabase.swift',
      '  private func finishLaunch() {\n    markUpdateAccessed()',
      '  private func finishLaunch() {\n' +
      '    if let update = launchedUpdate {\n' +
      '      do { try AIbertOtaJournal.selected(update) } catch {\n' +
      '        let callback = self.completion\n        self.completion = nil\n' +
      '        callback?(UpdatesError.appLauncherNoLaunchableUpdates(cause: error), false)\n        return\n      }\n    }\n' +
      '    markUpdateAccessed()'],
    [ios + 'AppLauncher/AppLauncherWithDatabase.swift',
      'self.completion!(error, self.launchAssetUrl != nil)\n        self.completion = nil',
      'let callback = self.completion\n        self.completion = nil\n        callback?(error, self.launchAssetUrl != nil)'],
    [ios + 'AppLauncher/AppLauncherWithDatabase.swift',
      'self.completion!(error, self.launchAssetUrl != nil)\n            self.completion = nil',
      'let callback = self.completion\n            self.completion = nil\n            callback?(error, self.launchAssetUrl != nil)'],
    [ios + 'AppLauncher/AppLauncherWithDatabase.swift',
      'self.completion!(UpdatesError.appLauncherLaunchAssetNotFound(updateId: launchedUpdate.updateId), false)\n        self.completion = nil',
      'let callback = self.completion\n        self.completion = nil\n        callback?(UpdatesError.appLauncherLaunchAssetNotFound(updateId: launchedUpdate.updateId), false)'],
    // Never silently select an unmodified prebuilt framework over the adapter.
    ['ios/EXUpdates.podspec',
      '  if !ex_updates_native_debug && !$ExpoUseSources&.include?(package[\'name\'])',
      '  if false && !ex_updates_native_debug && !$ExpoUseSources&.include?(package[\'name\'])'],
  ];
}

function replaceChecked(source, before, after, label, expected = 1) {
  if (source.split(before).length !== expected + 1) {
    throw new Error('Self-host OTA adapter anchor mismatch: ' + label);
  }
  return source.split(before).join(after);
}

function patchSources(readSource) {
  const result = new Map();
  for (const [file, before, after, expected] of patches()) {
    result.set(file, replaceChecked(result.get(file) ?? readSource(file), before, after, file, expected));
  }
  return result;
}

module.exports = { patchSources, replaceChecked, patches };
