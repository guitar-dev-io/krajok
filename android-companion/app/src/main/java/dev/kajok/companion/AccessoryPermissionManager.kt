package dev.kajok.companion

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.UsbAccessory
import android.hardware.usb.UsbManager
import android.os.Build

/**
 * Android's permission for the accessory. Opening the app from the dialog that appears on plugging in grants it;
 * opened by hand, it has to be asked for.
 */
class AccessoryPermissionManager(private val context: Context) {
    private val usb = context.getSystemService(Context.USB_SERVICE) as UsbManager
    private var receiver: BroadcastReceiver? = null

    fun granted(a: UsbAccessory) = usb.hasPermission(a)

    fun request(a: UsbAccessory, answer: (Boolean) -> Unit) {
        close()
        val action = context.packageName + ".USB_PERMISSION"
        val r = object : BroadcastReceiver() {
            override fun onReceive(c: Context, i: Intent) {
                close()
                answer(usb.hasPermission(a))
            }
        }
        receiver = r
        if (Build.VERSION.SDK_INT >= 33) context.registerReceiver(r, IntentFilter(action), Context.RECEIVER_NOT_EXPORTED)
        else context.registerReceiver(r, IntentFilter(action))
        // mutable, as the system adds its answer to it; explicit, so nothing else gets it
        val flags = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
        usb.requestPermission(a, PendingIntent.getBroadcast(context, 0, Intent(action).setPackage(context.packageName), flags))
    }

    fun close() {
        receiver?.let { context.unregisterReceiver(it) }
        receiver = null
    }
}
