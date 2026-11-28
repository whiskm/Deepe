using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

// One monitor in physical pixels in, a resized JPEG on stdout out.
// This process has no windows or input hooks.
internal static class ScreenCapture
{
    [DllImport("shcore.dll")]
    private static extern int SetProcessDpiAwareness(int awareness);

    [DllImport("dwmapi.dll")]
    private static extern int DwmFlush();

    private static int Main(string[] args)
    {
        try
        {
            if (args.Length != 6) return 2;
            int[] rect = Array.ConvertAll(args, int.Parse);
            SetProcessDpiAwareness(2);
            DwmFlush();
            using (var screen = new Bitmap(rect[2], rect[3], PixelFormat.Format24bppRgb))
            using (var output = new Bitmap(rect[4], rect[5], PixelFormat.Format24bppRgb))
            {
                using (Graphics g = Graphics.FromImage(screen))
                    g.CopyFromScreen(rect[0], rect[1], 0, 0, screen.Size);
                using (Graphics g = Graphics.FromImage(output))
                {
                    g.InterpolationMode = InterpolationMode.HighQualityBilinear;
                    g.DrawImage(screen, new Rectangle(Point.Empty, output.Size));
                }
                var jpeg = Array.Find(ImageCodecInfo.GetImageEncoders(), c => c.FormatID == ImageFormat.Jpeg.Guid);
                using (var options = new EncoderParameters(1))
                using (var stream = Console.OpenStandardOutput())
                {
                    options.Param[0] = new EncoderParameter(Encoder.Quality, 82L);
                    output.Save(stream, jpeg, options);
                }
            }
            return 0;
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e.Message);
            return 1;
        }
    }
}
