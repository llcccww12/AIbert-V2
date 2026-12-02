import ExpoModulesCore
import Foundation

public final class AIbertCompressionModule: Module {
  private let queue = DispatchQueue(label: "app.aibert.compression", qos: .userInitiated)

  public func definition() -> ModuleDefinition {
    Name("AIbertCompression")

    AsyncFunction("gunzipBase64") { (base64: String, maxChars: Int) throws -> String in
      do {
        return try AIbertGzipDecoder.gunzipBase64(base64, maxChars: maxChars)
      } catch AIbertGzipError.limitExceeded {
        throw Exception(
          name: "DECOMPRESSED_LIMIT_EXCEEDED",
          description: "decompressed text exceeds limit"
        )
      } catch AIbertGzipError.invalidBase64 {
        throw Exception(
          name: "INVALID_BASE64",
          description: "invalid base64 payload"
        )
      } catch {
        throw Exception(
          name: "GZIP_DECODE_FAILED",
          description: "gzip decode failed"
        )
      }
    }.runOnQueue(queue)
  }
}
