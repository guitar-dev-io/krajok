import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.os.Looper;
import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.util.HashSet;
import java.util.Set;

/**
 * Writes the icons of the apps that can be opened, one a line: the package's name, a space, a PNG in base64.
 * Kajok runs it in the phone's shell (app_process) and takes it away again; nothing is installed.
 * Built by dev/build-icons.sh into core/assets/icons.dex.
 */
public class Icons {
    private static final int SIDE = 96;

    public static void main(String[] args) throws Exception {
        Looper.prepareMainLooper();
        Class<?> thread = Class.forName("android.app.ActivityThread");
        Context context = (Context) thread.getMethod("getSystemContext").invoke(thread.getMethod("systemMain").invoke(null));
        PackageManager pm = context.getPackageManager();
        Set<String> seen = new HashSet<>();
        for (String kind : new String[] {Intent.CATEGORY_LAUNCHER, Intent.CATEGORY_LEANBACK_LAUNCHER}) {
            for (ResolveInfo r : pm.queryIntentActivities(new Intent(Intent.ACTION_MAIN).addCategory(kind), 0)) {
                String name = r.activityInfo.packageName;
                if (!seen.add(name)) continue;
                try {
                    Drawable icon = pm.getApplicationIcon(name);
                    Bitmap picture = Bitmap.createBitmap(SIDE, SIDE, Bitmap.Config.ARGB_8888);
                    icon.setBounds(0, 0, SIDE, SIDE);
                    icon.draw(new Canvas(picture));
                    ByteArrayOutputStream png = new ByteArrayOutputStream();
                    picture.compress(Bitmap.CompressFormat.PNG, 100, png);
                    System.out.println(name + " " + Base64.encodeToString(png.toByteArray(), Base64.NO_WRAP));
                } catch (Throwable e) {
                    // the app is listed without a picture
                }
            }
        }
        System.exit(0);
    }
}
