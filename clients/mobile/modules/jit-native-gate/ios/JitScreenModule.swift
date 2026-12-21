import ExpoModulesCore
import UIKit

/** A transient working-screen frame. No URL loader, shared image cache, file, or input API. */
public final class JitScreenModule: Module {
  public func definition() -> ModuleDefinition {
    Name("JitScreen")
    View(JitFrame.self) {
      Prop("png") { (view: JitFrame, data: String) in
        view.display(data)
      }
    }
  }
}

final class JitFrame: ExpoView {
  private let image = UIImageView()
  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    image.contentMode = .scaleAspectFit
    addSubview(image)
  }
  override func layoutSubviews() {
    super.layoutSubviews()
    image.frame = bounds
  }
  func display(_ encoded: String) {
    image.image = nil
    guard encoded.utf8.count <= 11_184_812, let data = Data(base64Encoded: encoded) else { return }
    image.image = UIImage(data: data)
  }
}
