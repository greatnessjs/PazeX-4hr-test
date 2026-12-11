import Flutter
import UIKit

@main
@objc class AppDelegate: FlutterAppDelegate {
  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    GeneratedPluginRegistrant.register(with: self)
    if let registrar = self.registrar(forPlugin: "LocalMap") {
      registrar.register(LocalMapFactory(), withId: "demo/local-map")
    }
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }
}

class LocalMapFactory: NSObject, FlutterPlatformViewFactory {
  func create(withFrame frame: CGRect, viewIdentifier viewId: Int64, arguments args: Any?) -> FlutterPlatformView {
    return LocalMap(frame: frame)
  }
}
class LocalMap: NSObject, FlutterPlatformView {
  private let map: MapCanvas
  init(frame: CGRect) { map = MapCanvas(frame: frame); super.init() }
  func view() -> UIView { map }
}
class MapCanvas: UIView {
  override func draw(_ rect: CGRect) {
    guard let context = UIGraphicsGetCurrentContext() else { return }
    UIColor(red: 0.87, green: 0.91, blue: 0.87, alpha: 1).setFill()
    context.fill(bounds)
    for row in 0...18 {
      for column in 0...12 {
        let x = bounds.width * CGFloat(column) / 12
        let y = bounds.height * CGFloat(row) / 18
        UIColor(red: 0.79, green: 0.84, blue: 0.79, alpha: 1).setFill()
        UIBezierPath(roundedRect: CGRect(x: x + 3, y: y + 3, width: bounds.width / 12 - 6, height: bounds.height / 18 - 6), cornerRadius: 3).fill()
      }
    }
    UIColor.white.setStroke()
    context.setLineWidth(3)
    for i in 1...12 {
      context.move(to: CGPoint(x: bounds.width * CGFloat(i) / 12, y: 0))
      context.addLine(to: CGPoint(x: bounds.width * CGFloat(i) / 12, y: bounds.height))
    }
    for i in 1...18 {
      context.move(to: CGPoint(x: 0, y: bounds.height * CGFloat(i) / 18))
      context.addLine(to: CGPoint(x: bounds.width, y: bounds.height * CGFloat(i) / 18))
    }
    context.strokePath()
    ("North district" as NSString).draw(at: CGPoint(x: 12, y: bounds.height * 0.45), withAttributes: [.font: UIFont.systemFont(ofSize: 13), .foregroundColor: UIColor.darkGray])
  }
}
