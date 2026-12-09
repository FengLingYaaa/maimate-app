/**
 * v1.20.0：应用内统一弹窗（替代原生 Alert.alert），从推分计划页的 ConfirmDialog 抽出并支持多个按钮。
 * 用法与 Alert 相近：title + message + actions；点遮罩或系统返回等同「取消」。
 * 两个以内的按钮横排靠右；三个及以上竖排，便于放「全部成绩变化 / 仅 B50 提升 / 取消」这类选项。
 */

import React from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Colors } from '../constants';

export interface AppDialogAction {
  text: string;
  /** cancel=灰色取消；destructive=红色危险操作；primary=主色确认；default=描边按钮。 */
  style?: 'cancel' | 'destructive' | 'primary' | 'default';
  onPress?: () => void;
}

export interface AppDialogRequest {
  title: string;
  message?: string;
  actions: AppDialogAction[];
}

/** 常用的「取消 + 确认」两按钮弹窗。 */
export function confirmDialog(title: string, message: string, confirmText: string, onConfirm: () => void, destructive = true): AppDialogRequest {
  return {
    title,
    message,
    actions: [
      { text: '取消', style: 'cancel' },
      { text: confirmText || '确定', style: destructive ? 'destructive' : 'primary', onPress: onConfirm },
    ],
  };
}

/** 只有一个「知道了」按钮的提示弹窗。 */
export function noticeDialog(title: string, message: string): AppDialogRequest {
  return { title, message, actions: [{ text: '知道了', style: 'primary' }] };
}

export function AppDialog({ request, onClose }: { request: AppDialogRequest | null; onClose: () => void }) {
  const actions = request?.actions ?? [];
  const vertical = actions.length > 2;
  const press = (action: AppDialogAction) => {
    onClose();
    action.onPress?.();
  };
  return (
    <Modal transparent visible={request !== null} animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.overlay} onPress={onClose}>
        <Pressable style={styles.card} onPress={event => event.stopPropagation()}>
          <Text style={styles.title}>{request?.title}</Text>
          {!!request?.message && <Text style={styles.message}>{request.message}</Text>}
          <View style={vertical ? styles.actionsVertical : styles.actions}>
            {actions.map(action => {
              const style = action.style ?? 'default';
              return (
                <Pressable
                  key={action.text}
                  style={[styles.button, vertical && styles.buttonVertical, buttonStyles[style]]}
                  onPress={() => press(action)}
                  accessibilityRole="button"
                >
                  <Text style={[styles.buttonText, textStyles[style]]}>{action.text}</Text>
                </Pressable>
              );
            })}
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: Colors.bg.overlay, alignItems: 'center', justifyContent: 'center', padding: 32 },
  card: { width: '100%', maxWidth: 340, borderRadius: 16, backgroundColor: Colors.bg.secondary, borderWidth: 1, borderColor: Colors.border.medium, padding: 18, gap: 10 },
  title: { fontSize: 16, fontWeight: '800', color: Colors.text.primary },
  message: { fontSize: 12, lineHeight: 19, color: Colors.text.secondary },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 4 },
  actionsVertical: { gap: 8, marginTop: 4 },
  button: { paddingHorizontal: 16, paddingVertical: 9, borderRadius: 10, alignItems: 'center' },
  buttonVertical: { paddingVertical: 11 },
  buttonText: { fontSize: 13, fontWeight: '800' },
});

const buttonStyles = StyleSheet.create({
  cancel: { backgroundColor: Colors.bg.tertiary },
  destructive: { backgroundColor: Colors.functional.danger },
  primary: { backgroundColor: Colors.accent.secondary },
  default: { borderWidth: 1, borderColor: Colors.accent.secondary },
});

const textStyles = StyleSheet.create({
  cancel: { color: Colors.text.secondary, fontWeight: '700' },
  destructive: { color: '#fff' },
  primary: { color: '#fff' },
  default: { color: Colors.accent.secondary },
});
