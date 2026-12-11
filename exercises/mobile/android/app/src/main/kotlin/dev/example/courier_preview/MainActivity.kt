package dev.example.courier_preview

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.view.View
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.StandardMessageCodec
import io.flutter.plugin.platform.PlatformView
import io.flutter.plugin.platform.PlatformViewFactory

class MainActivity : FlutterActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        flutterEngine.platformViewsController.registry.registerViewFactory("demo/local-map", LocalMapFactory())
    }
}
class LocalMapFactory : PlatformViewFactory(StandardMessageCodec.INSTANCE) {
    override fun create(context: Context, viewId: Int, args: Any?): PlatformView = LocalMap(context)
}
class LocalMap(context: Context) : PlatformView {
    private val map = object : View(context) {
        private val brush = Paint(Paint.ANTI_ALIAS_FLAG)
        override fun onDraw(canvas: Canvas) {
            canvas.drawColor(Color.rgb(221, 231, 221))
            for (row in 0..18) for (column in 0..12) {
                val x = width * column / 12f
                val y = height * row / 18f
                brush.color = if ((row + column) % 5 == 0) Color.rgb(179, 207, 177) else Color.rgb(207, 215, 206)
                canvas.drawRoundRect(x + 8, y + 8, x + width / 12f - 8, y + height / 18f - 8, 6f, 6f, brush)
            }
            brush.color = Color.WHITE
            brush.strokeWidth = 8f
            for (i in 1..12) canvas.drawLine(width * i / 12f, 0f, width * i / 12f, height.toFloat(), brush)
            for (i in 1..18) canvas.drawLine(0f, height * i / 18f, width.toFloat(), height * i / 18f, brush)
            brush.color = Color.rgb(91, 113, 101)
            brush.textSize = 28f
            canvas.drawText("North district", 24f, height * .45f, brush)
            canvas.drawText("River road", width * .55f, height * .75f, brush)
        }
    }
    override fun getView(): View = map
    override fun dispose() {}
}
