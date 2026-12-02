import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { Text } from '@/components/AppText';
import { MobileLoginHandoffStage } from '@/components/MobileLoginHandoffStage';
import {
  fontWeight,
  useTheme,
  useThemedStyles,
  type ThemeColors,
} from '@/theme';
import { lineHeight, spacing, typeScale } from '@/theme/tokens';

/**
 * CenteredScreen —— 启动期全屏占位屏。
 *
 * splash 变体(PR4a 白底体系重写,implementation-plan Step 5 WHAT1):
 * 复用 MobileLoginHandoffStage 唯一品牌宿主(主题 surface 底 + wave4 双红渐变 +
 * 立绘/SLOGAN/字标静态品牌,750 stage 几何)。
 *
 * default 变体保持原样(通用 loading/占位)。
 */
export function CenteredScreen({
  title,
  subtitle,
  variant = 'default',
}: {
  title: string;
  subtitle?: string;
  variant?: 'default' | 'splash';
}) {
  const styles = useThemedStyles(makeStyles);
  const { colors } = useTheme();

  if (variant === 'splash') {
    return (
      <MobileLoginHandoffStage
        accessibilityLabel={title}
        testID="startup.splash"
      />
    );
  }

  return (
    <View style={styles.root}>
      <ActivityIndicator color={colors.textSecondary} />
      <Text style={styles.title}>{title}</Text>
      {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
    </View>
  );
}

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  root: {
    alignItems: 'center',
    backgroundColor: colors.surface,
    flex: 1,
    gap: spacing.sm,
    justifyContent: 'center',
    padding: spacing.xl,
  },
  title: {
    color: colors.textPrimary,
    fontSize: typeScale.title,
    lineHeight: lineHeight.title,
    fontWeight: fontWeight.semibold,
  },
  subtitle: {
    color: colors.textSecondary,
    fontSize: typeScale.body,
    lineHeight: lineHeight.body,
    textAlign: 'center',
  },
});
