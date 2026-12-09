package expo.modules.updates

import android.content.Context
import expo.modules.updates.db.entity.UpdateEntity
import expo.modules.updates.db.enums.UpdateStatus
import java.io.File
import java.util.Date
import java.util.UUID

fun main(args: Array<String>) {
  val root = File(args[0])
  val context = Context(File(root, "journal-cases"))
  UpdatesController.instance.context = context
  fun config(channel: String = "release") = UpdatesConfiguration(context, null, false,
    UpdatesConfigurationOverride(null, AIbertOtaJournal.headers(channel)))
  fun update(sequence: Int, channel: String = "release", embedded: Boolean = false): UpdateEntity = UpdateEntity(
    UUID.fromString("00000000-0000-4000-8000-" + sequence.toString().padStart(12, '0')),
    UpdatesConfiguration.fixtureRuntime, config().scopeKey,
    if (embedded) UpdateStatus.EMBEDDED else UpdateStatus.READY,
    config().updateUrl, AIbertOtaJournal.headers(if (embedded) "release" else channel), Date(sequence.toLong())
  )
  fun selected(vararg updates: UpdateEntity) = AIbertOtaJournal.select(updates.toList(), config())?.update
  fun fetch(update: UpdateEntity, channel: String): String {
    val token = AIbertOtaJournal.begin(channel)
    AIbertOtaJournal.downloaded(update, config(channel))
    return token
  }
  val embedded = update(1, embedded = true)
  val release = update(2)
  val beta = update(3, "beta")
  val canary = update(4, "canary")
  val unrelated = update(5)
  var binary = embedded
  fun reboot() {
    AIbertOtaJournal.prepare(context)
    AIbertOtaJournal.observeEmbedded(binary)
  }
  AIbertOtaJournal.validateHeaders(null)
  check(runCatching { AIbertOtaJournal.validateHeaders(mapOf("x-aibert-update-channel" to "beta")) }.isFailure)

  context.preferences.strings["updatesConfigOverride"] = "legacy malformed override"
  reboot()
  check(!context.preferences.strings.containsKey("updatesConfigOverride"))
  check(selected(embedded, unrelated) === embedded)
  AIbertOtaJournal.confirmed(embedded)
  AIbertOtaJournal.finish(fetch(release, "release"))
  AIbertOtaJournal.selected(release)
  AIbertOtaJournal.confirmed(release)
  check(AIbertOtaJournal.pinned(release.id) && !AIbertOtaJournal.pinned(unrelated.id))

  AIbertOtaJournal.begin("beta")
  reboot()
  check(selected(embedded, release, beta) === release)
  check(AIbertOtaJournal.currentHeaders() == AIbertOtaJournal.headers("release"))
  fetch(beta, "beta")
  reboot()
  check(selected(embedded, release, beta) === beta)
  check(AIbertOtaJournal.pinned(release.id) && AIbertOtaJournal.pinned(beta.id))
  AIbertOtaJournal.selected(beta)
  AIbertOtaJournal.finish(fetch(beta, "beta"))
  reboot()
  check(selected(embedded, release, beta) === beta)
  AIbertOtaJournal.selected(beta)
  reboot()
  check(selected(embedded, release, beta) === release)
  check(!AIbertOtaJournal.pinned(beta.id))

  AIbertOtaJournal.finish(fetch(canary, "canary"))
  AIbertOtaJournal.selected(canary)
  check(AIbertOtaJournal.failed(canary))
  check(selected(embedded, release, canary) === release)
  check(UpdatesController.instance.lastHeaders == AIbertOtaJournal.headers("release"))
  val nextBeta = update(6, "beta")
  AIbertOtaJournal.finish(fetch(nextBeta, "beta"))
  AIbertOtaJournal.selected(nextBeta)
  AIbertOtaJournal.confirmed(nextBeta)
  check(!AIbertOtaJournal.failed(nextBeta))
  reboot()
  check(selected(embedded, release, nextBeta) === nextBeta)
  check(!AIbertOtaJournal.pinned(release.id))
  AIbertOtaJournal.rolledBackToEmbedded()
  check(selected(embedded, nextBeta) === embedded)

  // Expo reuses the DB download identity when an identical ID moves channels.
  val promoted = update(8, "beta")
  val promoteToken = AIbertOtaJournal.begin("release")
  AIbertOtaJournal.downloaded(promoted, config("release"))
  AIbertOtaJournal.finish(promoteToken)
  check(selected(embedded, promoted) === promoted)
  AIbertOtaJournal.confirmed(promoted)
  val olderBinary = update(7, embedded = true)
  binary = olderBinary
  reboot()
  check(selected(embedded, olderBinary, promoted) === promoted)
  val equalBinary = update(9, embedded = true).copy(commitTime = promoted.commitTime)
  binary = equalBinary
  reboot()
  check(selected(equalBinary, promoted) === promoted)
  val newerBinary = update(10, embedded = true)
  binary = newerBinary
  reboot()
  check(selected(embedded, newerBinary, promoted) === newerBinary)
  check(!AIbertOtaJournal.pinned(promoted.id))
  AIbertOtaJournal.confirmed(newerBinary)
  // A deliberately requested older channel after installation is not pruned on
  // every boot; only an actual change to the binary identity triggers pruning.
  val explicitOlder = update(6, "release")
  AIbertOtaJournal.finish(fetch(explicitOlder, "release"))
  reboot()
  check(selected(newerBinary, explicitOlder) === explicitOlder)
  AIbertOtaJournal.confirmed(explicitOlder)
  val newerPending = update(12, "beta")
  AIbertOtaJournal.finish(fetch(newerPending, "beta"))
  val nextBinary = update(11, embedded = true)
  binary = nextBinary
  reboot()
  check(selected(nextBinary, newerPending) === newerPending)
  check(AIbertOtaJournal.failed(newerPending))
  check(selected(newerBinary, nextBinary, newerPending) === nextBinary)

  UpdatesConfiguration.fixtureRuntime = "r2"
  val embedded2 = update(7, embedded = true)
  binary = embedded2
  reboot()
  check(selected(embedded2, release) === embedded2)
  check(!AIbertOtaJournal.pinned(nextBeta.id))
  val notDirectory = File(root, "not-a-directory").apply { writeText("fixture") }
  val unavailable = Context(notDirectory)
  unavailable.preferences.writable = false
  AIbertOtaJournal.prepare(unavailable)
  AIbertOtaJournal.observeEmbedded(embedded2)
  check(AIbertOtaJournal.capabilities()["available"] == false)
  check(selected(embedded2, update(15)) === embedded2)
  check(runCatching { AIbertOtaJournal.begin("release") }.isFailure)
  println("PASS: Android journal migration, kill windows, pending retry, same-process rollback, pinning, runtime and I/O cases")
}
