import ExpoModulesCore
import UIKit

public final class AIbertNotificationStateModule: Module {
  public func definition() -> ModuleDefinition {
    Name("AIbertNotificationState")
    AsyncFunction("retire") { (recipient: String, ids: [String], promise: Promise) in
      NotificationRetirement.retire(["recipientId": recipient, "dismissIds": ids]) { promise.resolve(nil) }
    }
  }
}
public final class AIbertNotificationStateSubscriber: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any],
    fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void) {
    guard userInfo["dismissIds"] != nil else { completionHandler(.noData); return }
    NotificationRetirement.retire(userInfo) { completionHandler(.newData) }
  }
}
