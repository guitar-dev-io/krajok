package dev.kajok.companion

import android.content.Context
import android.hardware.usb.UsbAccessory
import android.hardware.usb.UsbManager
import android.os.ParcelFileDescriptor

/** Finds the computer that introduced itself as Kajok, and opens the cable to it. */
class UsbAccessoryManager(context: Context) {
    private val usb = context.getSystemService(Context.USB_SERVICE) as UsbManager

    fun attached(): UsbAccessory? = usb.accessoryList?.firstOrNull(::ours)

    fun ours(a: UsbAccessory) = a.manufacturer == "Kajok" && a.model == "Kajok Companion"

    /** Null when Android does not give it: no permission, or the cable is out. */
    fun open(a: UsbAccessory): ParcelFileDescriptor? = try {
        usb.openAccessory(a)
    } catch (e: SecurityException) {
        null
    } catch (e: IllegalArgumentException) {
        null
    }
}
